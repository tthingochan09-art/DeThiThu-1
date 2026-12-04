import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const tempDirectory = await mkdtemp(resolve(tmpdir(), 'school-api-test-'));
const dbPath = resolve(tempDirectory, 'test.sqlite');
const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
const server = spawn(process.execPath, [entry], {
    env: { ...process.env, DB_PATH: dbPath, HOST: '127.0.0.1', PORT: '0', COOKIE_SECURE: '0', SEED_DEMO: '1', APP_ORIGIN: '', JWT_SECRET: '' },
    stdio: ['ignore', 'pipe', 'inherit']
});

try {
    const port = await new Promise((resolve, reject) => {
        server.once('exit', code => reject(new Error('Server exited: ' + code)));
        server.stdout.on('data', chunk => {
            const match = String(chunk).match(/port (\d+)/);
            if (match) resolve(Number(match[1]));
        });
    });
    const origin = 'http://127.0.0.1:' + port;
    const root = await fetch(origin, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/swagger');
    const swagger = await fetch(origin + '/swagger');
    assert.match(await swagger.text(), /src="\/swagger-ui\/swagger-ui-bundle.js"/);
    for (const name of ['swagger-init.js', 'swagger-ui/swagger-ui.css', 'swagger-ui/swagger-ui-bundle.js']) {
        const asset = await fetch(origin + '/' + name);
        assert.equal(asset.status, 200);
        assert.ok((await asset.arrayBuffer()).byteLength > 100);
    }
    const spec = await (await fetch(origin + '/openapi.json')).json();
    const documented = Object.entries(spec.paths).flatMap(([path, methods]) =>
        Object.keys(methods).map(method => method.toUpperCase() + ' ' + path.replace(/\{\w+Id\}/g, '#')));
    const { readFileSync } = await import('node:fs');
    const implemented = [...readFileSync(entry, 'utf8').matchAll(/^route\('([A-Z]+)', '([^']+)'/gm)]
        .map(([, method, path]) => method + ' /api' + path.replace(/\([^)]*\)/g, '#'));
    assert.deepEqual(documented.sort(), implemented.sort());
    assert.equal(documented.length, 17);
    console.log('Swagger assets and all ' + documented.length + ' documented routes verified.');
    let total = 0;
    async function request(status, method, path, { body, cookie, headers = {} } = {}) {
        const response = await fetch('http://127.0.0.1:' + port + '/api' + path, {
            method,
            headers: { ...(body && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...headers },
            body: body && JSON.stringify(body)
        });
        const data = await response.text();
        assert.equal(response.status, status, method + ' ' + path + ' ' + data);
        assert.doesNotMatch(data, /PasswordHash|school_token|Abc@123/i);
        total++;
        const setCookie = response.headers.get('set-cookie');
        return { data: data ? JSON.parse(data) : undefined, setCookie, cookie: setCookie?.split(';')[0] };
    }
    const login = (code, password = 'Abc@123', status = 200) =>
        request(status, 'POST', '/auth/login', { body: { code, password } });
    const call = (cookie, status, method, path, body) =>
        request(status, method, path, { cookie, body });
    const db = new DatabaseSync(dbPath, { readOnly: true });
    for (const [table, count] of [['Teacher', 2], ['Class', 3], ['Student', 10]]) {
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count, count);
    }
    const hashes = db.prepare('SELECT PasswordHash FROM Student UNION ALL SELECT PasswordHash FROM Teacher').all();
    assert.equal(new Set(hashes.map(x => x.PasswordHash)).size, 12);
    assert.ok(hashes.every(x => /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(x.PasswordHash)));
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    db.close();

    await call(null, 401, 'GET', '/auth/me');
    await call(null, 401, 'POST', '/auth/register', {});
    await login('GV001', 'bad', 401);
    const teacher = await login('GV001');
    const t = teacher.cookie;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const alternate = t.slice(0, -1) + alphabet[alphabet.indexOf(t.at(-1)) + 1];
    const forgedEncoding = await fetch(origin + '/api/auth/me', { headers: { Cookie: alternate } });
    const foreignOrigin = await fetch(origin + '/api/auth/login', {
        method: 'POST',
        headers: { Origin: 'http://127.0.0.1:9999', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'GV001', password: 'Abc@123' })
    });
    assert.equal(forgedEncoding.status, 401);
    assert.equal(foreignOrigin.status, 403);
    const logoutFromAnotherOrigin = await fetch(origin + '/api/auth/logout', {
        method: 'POST', headers: { Origin: 'http://127.0.0.1:9999', Cookie: t }
    });
    assert.equal(logoutFromAnotherOrigin.status, 403);
    await request(200, 'GET', '/auth/me', { cookie: t });
    const badUtf8 = Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125]);
    const bodyCases = [
        { body: '{', status: 400 },
        { body: badUtf8, status: 400 },
        { body: '[]', status: 400 },
        { body: '{}', type: 'text/plain', status: 415 },
        { body: ' '.repeat(16 * 1024 + 1), status: 413 },
        { body: (async function* () { yield Buffer.alloc(8192); yield Buffer.alloc(8193); })(), status: 413 }
    ];
    for (const { body, type, status } of bodyCases) {
        const response = await fetch(origin + '/api/auth/login', {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': type || 'application/json' },
            duplex: 'half', body
        });
        assert.equal(response.status, status);
        assert.equal(typeof (await response.json()).error, 'string');
        total++;
    }
    total += 3;
    const other = (await login('GV002')).cookie;
    const student = (await login('SV001')).cookie;
    assert.equal(teacher.data.role, 'teacher');
    assert.match(teacher.setCookie, /HttpOnly; SameSite=Strict; Max-Age=3600/);
    await call(t.replace(/(\.[^.]+)$/, (_, s) => '.' + (s[1] === 'A' ? 'B' : 'A') + s.slice(2)), 401, 'GET', '/auth/me');
    assert.equal((await call(student, 200, 'GET', '/auth/me')).data.role, 'student');
    await call(student, 403, 'GET', '/teacher/classes');
    await call(student, 403, 'POST', '/auth/register', {});
    await call(t, 403, 'GET', '/student/class');
    const classes = (await call(t, 200, 'GET', '/teacher/classes')).data;
    const [first, second] = classes.map(row => row.ClassId);
    const foreign = (await call(other, 200, 'GET', '/teacher/classes')).data[0].ClassId;
    const ownClass = (await call(student, 200, 'GET', '/student/class')).data;
    assert.equal(ownClass.teacher.MSGV, 'GV001');
    const classmates = (await call(student, 200, 'GET', '/student/classmates')).data;
    assert.ok(classmates.length && classmates.every(x => Object.keys(x).join() === 'MSSV,FullName' && x.MSSV !== 'SV001'));
    await call(other, 404, 'GET', '/teacher/classes/' + first + '/students');
    await call(t, 409, 'DELETE', '/teacher/classes/' + first);
    await call(t, 409, 'POST', '/teacher/classes', { classCode: 'be01', className: 'Trùng' });
    const created = (await call(t, 201, 'POST', '/teacher/classes', { classCode: 'NEW', className: 'Mới' })).data;
    const newClass = '/teacher/classes/' + created.ClassId;
    await call(other, 404, 'PATCH', newClass, { className: 'Sai quyền' });
    assert.equal((await call(t, 200, 'PATCH', newClass, { className: 'Mới 2' })).data.ClassName, 'Mới 2');

    const person = { mssv: 'SV011', fullName: 'Nguyễn An', dateOfBirth: '2005-02-28', email: 'test@example.test' };
    await call(t, 400, 'POST', newClass + '/students', { ...person, dateOfBirth: '2005-02-29' });
    await call(other, 404, 'POST', '/auth/register', { ...person, classId: created.ClassId });
    const account = (await call(t, 201, 'POST', '/auth/register', { ...person, classId: created.ClassId })).data;
    await call(t, 409, 'POST', newClass + '/students', person);
    await call(t, 409, 'POST', newClass + '/students', { ...person, mssv: 'GV001' });
    const secondAccount = (await call(t, 201, 'POST', newClass + '/students', { ...person, mssv: 'SV012' })).data;
    assert.equal((await call(t, 200, 'GET', newClass + '/students?q=sv011')).data.length, 1);
    assert.equal((await call(t, 200, 'GET', newClass + '/students?q=' + encodeURIComponent('NGUYỄN AN'))).data.length, 2);
    const target = '/teacher/students/' + account.StudentId;
    const { mssv, ...details } = person;
    await call(t, 400, 'PATCH', target, person);
    assert.equal((await call(t, 200, 'PATCH', target, { ...details, fullName: 'Trần An' })).data.FullName, 'Trần An');
    await call(other, 404, 'DELETE', target);
    await call(t, 404, 'PATCH', target + '/class', { classId: foreign });
    assert.equal((await call(t, 200, 'PATCH', target + '/class', { classId: second })).data.ClassId, second);
    const newStudent = (await login('SV011')).cookie;
    await call(newStudent, 400, 'POST', '/auth/change-password', { currentPassword: 'wrong', newPassword: 'OtherPass123' });
    await call(newStudent, 204, 'POST', '/auth/change-password', { currentPassword: 'Abc@123', newPassword: 'OtherPass123' });
    await call(newStudent, 401, 'GET', '/auth/me');
    await login('SV011', 'Abc@123', 401);
    const changed = (await login('SV011', 'OtherPass123')).cookie;
    await call(t, 204, 'POST', target + '/reset-password');
    await call(changed, 401, 'GET', '/auth/me');
    const reset = (await login('SV011')).cookie;
    await call(t, 204, 'DELETE', target);
    await call(reset, 401, 'GET', '/auth/me');
    await call(t, 204, 'DELETE', '/teacher/students/' + secondAccount.StudentId);
    await call(t, 204, 'DELETE', newClass);
    await request(403, 'POST', '/auth/logout', { cookie: t, headers: { 'Sec-Fetch-Site': 'cross-site' } });
    const logout = await call(t, 204, 'POST', '/auth/logout');
    assert.match(logout.setCookie, /Max-Age=0/);
    await call(t, 401, 'GET', '/auth/me');
    console.log('Passed ' + total + ' HTTP checks and database assertions.');
} finally {
    if (server.exitCode === null && server.signalCode === null) {
        const stopped = once(server, 'exit');
        server.kill();
        await stopped;
    }
    await rm(tempDirectory, { recursive: true, force: true });
}


