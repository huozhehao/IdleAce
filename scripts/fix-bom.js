const fs = require('fs');

const paths = [
  '/root/opt/idleace-ingest/releases/versions.json',
  '/var/www/idleace/releases/versions.json'
];

for (const path of paths) {
  let buf = fs.readFileSync(path);
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
    buf = buf.slice(3);
    fs.writeFileSync(path, buf);
    console.log('BOM removed from ' + path);
  } else {
    console.log('No BOM in ' + path);
  }
  const parsed = JSON.parse(buf.toString('utf8'));
  console.log('  valid JSON: ' + JSON.stringify(parsed));
}
