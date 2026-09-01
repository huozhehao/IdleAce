const fs = require('fs');

const newVersions = {
  platforms: {
    win32: {
      releaseDate: '2026-06-08',
      url: 'http://154.8.151.225/releases/IdleAce-1.1.7-x64-Setup.exe',
      version: '1.1.7',
      size: 125436231,
      notes: '修复补卡生成错乱/反馈失败/历史模考重做异常/日历选中无反馈/HTML页面无法打开（asi.unpack）'
    }
  },
  minRequired: '1.1.0',
  latest: '1.1.7'
};

const json = JSON.stringify(newVersions, null, 2);
const buf = Buffer.from(json, 'utf8');

for (const p of ['/root/opt/idleace-ingest/releases/versions.json', '/var/www/idleace/releases/versions.json']) {
  fs.writeFileSync(p, buf);
  console.log('Updated: ' + p);
}
console.log('latest=1.1.5 -> 1.1.4 exe');
