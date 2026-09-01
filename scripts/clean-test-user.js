const fs = require('fs');
const d = JSON.parse(fs.readFileSync('/root/opt/idleace-ingest/server/users.json', 'utf8'));
d.users = d.users.filter(u => u.username !== 'zheng');
d.sessions = d.sessions.filter(s => d.users.some(u => u.id === s.userId));
fs.writeFileSync('/root/opt/idleace-ingest/server/users.json', JSON.stringify(d, null, 2));
console.log('users:', d.users.length, 'sessions:', d.sessions.length);
