import { createDocs } from './swagger.mjs';
import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { all, one, run, transaction, defaultPassword, hashPassword, verifyPassword } from './db.mjs';

const lifetime = 3600;
const secure = process.env.COOKIE_SECURE === '1';
const publicOrigin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null;
const maxJsonBytes = 16 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const cookieName = secure ? '__Host-school_token' : 'school_token';
const serveDocs = createDocs(cookieName);
const secret = process.env.JWT_SECRET || randomBytes(32);
if (typeof secret === 'string' && Buffer.byteLength(secret) < 32) {
    throw new Error('JWT_SECRET must contain at least 32 bytes');
}
const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const dummyHash = hashPassword(randomBytes(32).toString('hex'));
const now = () => Math.floor(Date.now() / 1000);
const sign = data => createHmac('sha256', secret).update(data).digest();
const tables = { teacher: ['Teacher', 'TeacherId', 'MSGV'], student: ['Student', 'StudentId', 'MSSV'] };

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const ok = data => [200, data];
const created = data => [201, data];
const empty = () => [204];

function account(role, id, includeHash = false) {
    const [table, idKey, code] = tables[role];
    const birth = role === 'student' ? ', DateOfBirth, ClassId' : '';
    const hash = includeHash ? ', PasswordHash' : '';
    return one('SELECT ' + idKey + ', ' + code + ', FullName, Email' + birth + hash +
        ' FROM ' + table + ' WHERE ' + idKey + ' = ?', id);
}

function setCookie(res, value, age) {
    res.setHeader('Set-Cookie', cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
        age + (secure ? '; Secure' : ''));
}

function issue(res, role, id) {
    const iat = now();
    const claims = { iss: 'school-api', sub: String(id), role, iat, exp: iat + lifetime,
        jti: randomBytes(32).toString('base64url') };
    const data = header + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url');
    run('DELETE FROM AuthSession WHERE ExpiresAt <= ?', iat);
    run('INSERT INTO AuthSession VALUES (?, ?, ?, ?)', claims.jti, role, id, claims.exp);
    setCookie(res, data + '.' + sign(data).toString('base64url'), lifetime);
}

function authenticate(req) {
    const cookie = (req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(cookieName + '='));
    const token = cookie?.slice(cookieName.length + 1) || '';
    const match = /^([\w-]+)\.([\w-]+)\.([\w-]{43})$/.exec(token);
    if (!match || match[1] !== header) fail(401, 'Bạn cần đăng nhập.');
    const expected = Buffer.from(sign(match[1] + '.' + match[2]).toString('base64url'));
    if (!timingSafeEqual(expected, Buffer.from(match[3]))) fail(401, 'Phiên đăng nhập không hợp lệ.');
    let claims;
    try { claims = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8')); }
    catch { fail(401, 'Phiên đăng nhập không hợp lệ.'); }
    const id = Number(claims?.sub);
    if (claims?.iss !== 'school-api' || !Object.hasOwn(tables, claims.role) ||
        !Number.isSafeInteger(id) || id < 1 || !Number.isInteger(claims.exp) || claims.exp <= now() ||
        typeof claims.jti !== 'string' ||
        !one('SELECT Jti FROM AuthSession WHERE Jti = ? AND Role = ? AND AccountId = ? AND ExpiresAt = ?',
            claims.jti, claims.role, id, claims.exp) || !account(claims.role, id)) {
        fail(401, 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ.');
    }
    return { role: claims.role, id, jti: claims.jti };
}

async function readJson(req) {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        fail(415, 'Yêu cầu Content-Type application/json.');
    }
    if (Number(req.headers['content-length']) > maxJsonBytes) fail(413, 'Dữ liệu gửi lên quá lớn.');
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxJsonBytes) fail(413, 'Dữ liệu gửi lên quá lớn.');
        chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(utf8.decode(Buffer.concat(chunks, size))); }
    catch { fail(400, 'JSON không hợp lệ.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Dữ liệu phải là một đối tượng JSON.');
    return body;
}

function field(body, name, max, pattern, min = 1) {
    const value = typeof body[name] === 'string' ? body[name].trim() : '';
    if (value.length < min || value.length > max || (pattern && !pattern.test(value))) {
        fail(400, 'Giá trị không hợp lệ: ' + name);
    }
    return value;
}
function password(body, name, min = 1) {
    const value = body[name];
    if (typeof value !== 'string' || value.length < min || value.length > 128) {
        fail(400, 'Độ dài mật khẩu không hợp lệ: ' + name);
    }
    return value;
}
function positiveId(value) {
    if (!Number.isSafeInteger(value) || value < 1) fail(400, 'ID phải là số nguyên dương.');
    return value;
}
function studentDetails(body) {
    const name = field(body, 'fullName', 100);
    const date = field(body, 'dateOfBirth', 10, /^\d{4}-\d{2}-\d{2}$/);
    const parsed = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date || date.slice(0, 4) === '0000') {
        fail(400, 'Ngày sinh không hợp lệ.');
    }
    return [name, date, field(body, 'email', 100, /^[^\s@]+@[^\s@]+\.[^\s@]+$/)];
}
const codePattern = /^[A-Za-z0-9_-]+$/;
const routes = [];
function route(method, expression, role, body, handle) {
    routes.push({ method, expression: new RegExp('^/api' + expression + '$'), role, body, handle });
}

const attempts = new Map();
const incrementAttempts = ip => {
    const time = now();
    if (attempts.size >= 10000) {
        for (const [address, entry] of attempts) if (entry.until <= time) attempts.delete(address);
    }
    const current = attempts.get(ip);
    if (!current || current.until <= time) {
        if (attempts.size >= 10000 && !current) fail(429, 'Vui lòng thử lại sau.');
        attempts.set(ip, { count: 1, until: time + 60 });
    } else if (++current.count > 15) {
        fail(429, 'Quá nhiều lần đăng nhập. Vui lòng thử lại sau.');
    }
};

route('POST', '/auth/login', 'public', true, ({ body, req, res }) => {
    incrementAttempts(req.socket.remoteAddress);
    const code = field(body, 'code', 10, codePattern);
    const input = password(body, 'password');
    const teacher = one('SELECT TeacherId AS id, PasswordHash FROM Teacher WHERE MSGV = ?', code);
    const student = one('SELECT StudentId AS id, PasswordHash FROM Student WHERE MSSV = ?', code);
    const match = teacher || student;
    if (!verifyPassword(input, match?.PasswordHash || dummyHash) || !match || (teacher && student)) {
        fail(401, 'Sai mã tài khoản hoặc mật khẩu.');
    }
    const role = teacher ? 'teacher' : 'student';
    issue(res, role, match.id);
    return ok({ role, profile: account(role, match.id) });
});
route('GET', '/auth/me', 'any', false, ({ auth }) =>
    ok({ role: auth.role, profile: account(auth.role, auth.id) }));
route('POST', '/auth/logout', 'any', false, ({ auth, res }) => {
    run('DELETE FROM AuthSession WHERE Jti = ?', auth.jti);
    setCookie(res, '', 0);
    return empty();
});
route('POST', '/auth/change-password', 'any', true, ({ auth, body, res }) => {
    const current = password(body, 'currentPassword');
    const replacement = password(body, 'newPassword', 7);
    const [table, idKey] = tables[auth.role];
    transaction(() => {
        const row = account(auth.role, auth.id, true);
        if (!row || !verifyPassword(current, row.PasswordHash)) fail(400, 'Mật khẩu hiện tại không đúng.');
        run('UPDATE ' + table + ' SET PasswordHash = ? WHERE ' + idKey + ' = ?', hashPassword(replacement), auth.id);
        run('DELETE FROM AuthSession WHERE Role = ? AND AccountId = ?', auth.role, auth.id);
    });
    setCookie(res, '', 0);
    return empty();
});

const classColumns = 'ClassId, ClassCode, ClassName, TeacherId';
function ownedClass(id, teacher) {
    const row = one('SELECT ' + classColumns + ' FROM Class WHERE ClassId = ? AND TeacherId = ?', id, teacher);
    if (!row) fail(404, 'Không tìm thấy lớp thuộc quyền phụ trách.');
    return row;
}
function ownedStudent(id, teacher) {
    const row = one(`SELECT s.StudentId, s.ClassId FROM Student s JOIN Class c ON c.ClassId = s.ClassId
        WHERE s.StudentId = ? AND c.TeacherId = ?`, id, teacher);
    if (!row) fail(404, 'Không tìm thấy sinh viên thuộc quyền phụ trách.');
    return row;
}

route('GET', '/teacher/classes', 'teacher', false, ({ auth }) =>
    ok(all('SELECT ' + classColumns + ' FROM Class WHERE TeacherId = ? ORDER BY ClassId', auth.id)));
route('POST', '/teacher/classes', 'teacher', true, ({ auth, body }) => {
    const code = field(body, 'classCode', 20, codePattern);
    const name = field(body, 'className', 100);
    const result = run('INSERT INTO Class (ClassCode, ClassName, TeacherId) VALUES (?, ?, ?)', code, name, auth.id);
    return created(ownedClass(result.lastInsertRowid, auth.id));
});
route('PATCH', '/teacher/classes/(\\d+)', 'teacher', true, ({ auth, body, ids: [id] }) => transaction(() => {
    ownedClass(id, auth.id);
    run('UPDATE Class SET ClassName = ? WHERE ClassId = ?', field(body, 'className', 100), id);
    return ok(ownedClass(id, auth.id));
}));
route('DELETE', '/teacher/classes/(\\d+)', 'teacher', false, ({ auth, ids: [id] }) => transaction(() => {
    ownedClass(id, auth.id);
    if (one('SELECT StudentId FROM Student WHERE ClassId = ? LIMIT 1', id)) fail(409, 'Lớp vẫn còn sinh viên.');
    run('DELETE FROM Class WHERE ClassId = ?', id);
    return empty();
}));
route('GET', '/teacher/classes/(\\d+)/students', 'teacher', false, ({ auth, url, ids: [id] }) => {
    ownedClass(id, auth.id);
    const keyword = (url.searchParams.get('q') || '').trim().normalize('NFC').toLocaleLowerCase('vi');
    if (keyword.length > 100) fail(400, 'Từ khóa dài tối đa 100 ký tự.');
    const rows = all(`SELECT StudentId, MSSV, FullName, DateOfBirth, Email, ClassId
        FROM Student WHERE ClassId = ? ORDER BY MSSV`, id);
    return ok(rows.filter(row => [row.MSSV, row.FullName]
        .some(value => value.normalize('NFC').toLocaleLowerCase('vi').includes(keyword))));
});

function registerStudent(auth, id, body) {
    return transaction(() => {
        ownedClass(id, auth.id);
        const code = field(body, 'mssv', 10, codePattern);
        const details = studentDetails(body);
        if (one('SELECT TeacherId FROM Teacher WHERE MSGV = ?', code) ||
            one('SELECT StudentId FROM Student WHERE MSSV = ?', code)) fail(409, 'Mã tài khoản đã được sử dụng.');
        const result = run(`INSERT INTO Student (MSSV, FullName, DateOfBirth, Email, PasswordHash, ClassId)
            VALUES (?, ?, ?, ?, ?, ?)`, code, ...details, hashPassword(defaultPassword), id);
        return created(account('student', result.lastInsertRowid));
    });
}
route('POST', '/auth/register', 'teacher', true, ({ auth, body }) =>
    registerStudent(auth, positiveId(body.classId), body));
route('POST', '/teacher/classes/(\\d+)/students', 'teacher', true, ({ auth, body, ids: [id] }) =>
    registerStudent(auth, id, body));
route('PATCH', '/teacher/students/(\\d+)', 'teacher', true, ({ auth, body, ids: [id] }) => transaction(() => {
    ownedStudent(id, auth.id);
    if (Object.keys(body).some(key => !['fullName', 'dateOfBirth', 'email'].includes(key))) {
        fail(400, 'Chỉ được cập nhật họ tên, ngày sinh và email.');
    }
    run('UPDATE Student SET FullName = ?, DateOfBirth = ?, Email = ? WHERE StudentId = ?',
        ...studentDetails(body), id);
    return ok(account('student', id));
}));
route('PATCH', '/teacher/students/(\\d+)/class', 'teacher', true, ({ auth, body, ids: [id] }) => transaction(() => {
    ownedStudent(id, auth.id);
    const destination = positiveId(body.classId);
    ownedClass(destination, auth.id);
    run('UPDATE Student SET ClassId = ? WHERE StudentId = ?', destination, id);
    return ok(account('student', id));
}));
route('DELETE', '/teacher/students/(\\d+)', 'teacher', false, ({ auth, ids: [id] }) => transaction(() => {
    ownedStudent(id, auth.id);
    run("DELETE FROM AuthSession WHERE Role = 'student' AND AccountId = ?", id);
    run('DELETE FROM Student WHERE StudentId = ?', id);
    return empty();
}));
route('POST', '/teacher/students/(\\d+)/reset-password', 'teacher', false, ({ auth, ids: [id] }) => transaction(() => {
    ownedStudent(id, auth.id);
    run('UPDATE Student SET PasswordHash = ? WHERE StudentId = ?', hashPassword(defaultPassword), id);
    run("DELETE FROM AuthSession WHERE Role = 'student' AND AccountId = ?", id);
    return empty();
}));

route('GET', '/student/class', 'student', false, ({ auth }) => {
    const row = one(`SELECT c.ClassId, c.ClassCode, c.ClassName, t.TeacherId, t.MSGV, t.FullName, t.Email
        FROM Student s JOIN Class c ON c.ClassId = s.ClassId JOIN Teacher t ON t.TeacherId = c.TeacherId
        WHERE s.StudentId = ?`, auth.id);
    const { ClassId, ClassCode, ClassName, ...teacher } = row;
    return ok({ ClassId, ClassCode, ClassName, teacher });
});
route('GET', '/student/classmates', 'student', false, ({ auth }) =>
    ok(all(`SELECT MSSV, FullName FROM Student
        WHERE ClassId = (SELECT ClassId FROM Student WHERE StudentId = ?) AND StudentId <> ?
        ORDER BY MSSV`, auth.id, auth.id)));

export const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        const url = new URL(req.url, 'http://localhost');
        if (req.method === 'GET' && serveDocs(url.pathname, res)) return;
        const selected = routes.find(item => item.method === req.method && item.expression.test(url.pathname));
        if (req.method !== 'GET') {
            const origin = req.headers.origin;
            const expectedOrigin = publicOrigin || (secure ? 'https://' : 'http://') + req.headers.host;
            if (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) ||
                (origin !== undefined && origin !== expectedOrigin)) {
                fail(403, 'Yêu cầu phải đến từ cùng nguồn.');
            }
        }
        if (!selected) {
            authenticate(req);
            fail(404, 'API không tồn tại.');
        }
        const auth = selected.role === 'public' ? null : authenticate(req);
        if (auth && selected.role !== 'any' && auth.role !== selected.role) fail(403, 'Bạn không có quyền.');
        const body = selected.body ? await readJson(req) : undefined;
        // Recheck after receiving the body because another request can revoke the session.
        if (auth && selected.body) authenticate(req);
        const ids = selected.expression.exec(url.pathname).slice(1).map(value => positiveId(Number(value)));
        const [status, data] = selected.handle({ req, res, auth, body, ids, url });
        res.statusCode = status;
        if (status === 204) return res.end();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(data));
    } catch (error) {
        const conflict = error.errcode === 2067 || error.errcode === 1555;
        res.statusCode = error.status || (conflict ? 409 : 500);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (res.statusCode === 413) {
            res.setHeader('Connection', 'close');
            req.resume();
        }
        if (res.statusCode === 500) console.error(error);
        res.end(JSON.stringify({
            error: error.status ? error.message : conflict ? 'Mã đã được sử dụng.' : 'Lỗi máy chủ.'
        }));
    }
});

server.listen(Number(process.env.PORT ?? 3000), process.env.HOST || '127.0.0.1', () => {
    console.log('School API listening on port ' + server.address().port);
});

