const { app, net, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const CLOUD_API_BASE_URL = String(process.env.CLOUD_API_BASE_URL || 'http://154.8.151.225').replace(/\/+$/, '');
let mainWindow = null;

function setMainWindow(win) { mainWindow = win; }

async function checkForUpdates() {
  if (!CLOUD_API_BASE_URL) return { ok: false, message: 'server not configured' };

  const currentVersion = app.getVersion();
  const url = `${CLOUD_API_BASE_URL}/api/update/check?version=${currentVersion}&platform=${process.platform}`;

  try {
    const response = await net.fetch(url);
    const data = await response.json();
    if (!data || !data.latest) return { ok: false, message: 'no version info' };

    const latest = data.latest;
    const platformInfo = data.platforms && data.platforms[process.platform];
    if (!platformInfo || !platformInfo.url) return { ok: false, message: 'no platform build' };

    if (latest === currentVersion) return { ok: true, updateAvailable: false, currentVersion, latestVersion: latest };

    return {
      ok: true,
      updateAvailable: true,
      currentVersion,
      latestVersion: latest,
      url: platformInfo.url,
      size: platformInfo.size || 0,
      releaseNotes: platformInfo.notes || '',
      releaseDate: platformInfo.releaseDate || '',
    };
  } catch (e) {
    return { ok: false, message: String(e.message || 'check failed') };
  }
}

function downloadUpdate(updateInfo, onProgress) {
  return new Promise((resolve, reject) => {
    const downloadDir = os.tmpdir();
    const fileName = `IdleAce-Update-${updateInfo.latestVersion}.exe`;
    const downloadPath = path.join(downloadDir, fileName);

    try {
      const request = net.request(updateInfo.url);
      const chunks = [];
      let downloaded = 0;

      request.on('response', (response) => {
        response.on('data', (chunk) => {
          chunks.push(chunk);
          downloaded += chunk.length;
          if (onProgress && updateInfo.size) {
            onProgress({ downloaded, total: updateInfo.size, percent: Math.round((downloaded / updateInfo.size) * 100) });
          }
        });

        response.on('end', () => {
          const buffer = Buffer.concat(chunks);
          fs.writeFileSync(downloadPath, buffer);
          resolve(downloadPath);
        });

        response.on('error', (err) => reject(err));
      });

      request.on('error', (err) => reject(err));
      request.end();
    } catch (e) {
      reject(e);
    }
  });
}

function showUpdateDialog(updateInfo, filePath) {
  if (!mainWindow) return;
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '版本更新',
    message: `新版本 ${updateInfo.latestVersion} 已下载完成`,
    detail: updateInfo.releaseNotes ? `更新内容：\n${updateInfo.releaseNotes}` : '',
    buttons: ['立即重启安装', '稍后安装'],
    defaultId: 0,
    cancelId: 1,
  }).then(({ response }) => {
    if (response === 0) {
      shell.openPath(filePath).then(() => {
        app.quit();
      });
    }
  });
}

module.exports = { setMainWindow, checkForUpdates, downloadUpdate, showUpdateDialog };
