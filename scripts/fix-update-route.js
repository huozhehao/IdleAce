const fs = require('fs');
const file = '/root/opt/idleace-ingest/server/ingest-server.js';
let content = fs.readFileSync(file, 'utf8');
content = content.replace(
  "req.url === '/api/update/check'",
  "req.url.startsWith('/api/update/check')"
);
fs.writeFileSync(file, content);
console.log('Fixed update check route');
