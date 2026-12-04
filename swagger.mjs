import { readFileSync } from 'node:fs';
const assets = '/swagger-ui';
const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Swagger UI · Quản lý lớp học</title>
<link rel="stylesheet" href="${assets}/swagger-ui.css">
</head>
<body>
<div id="swagger-ui"></div>
<script src="${assets}/swagger-ui-bundle.js"></script>
<script src="/swagger-init.js"></script>
</body>
</html>`;
const init = `window.onload = () => SwaggerUIBundle({
    url: '/openapi.json',
    dom_id: '#swagger-ui',
    validatorUrl: null,
    withCredentials: true,
    displayRequestDuration: true
});`;

const ref = name => ({ $ref: '#/components/schemas/' + name });
const integer = { type: 'integer', minimum: 1 };
const string = { type: 'string' };
const bounded = maxLength => ({ type: 'string', minLength: 1, maxLength });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties) });
const list = name => ({ type: 'array', items: ref(name) });
const json = (schema, example) => ({ 'application/json': { schema, ...(example && { example }) } });
const role = { type: 'string', enum: ['teacher', 'student'] };
const name = bounded(100);
const email = { ...bounded(100), format: 'email' };
const idCode = { ...bounded(10), pattern: '^[A-Za-z0-9_-]+$' };
const classCode = { ...bounded(20), pattern: '^[A-Za-z0-9_-]+$' };
const password = { ...bounded(128), format: 'password' };
const date = { type: 'string', format: 'date' };
const teacher = { TeacherId: integer, MSGV: idCode, FullName: name, Email: email };
const student = { StudentId: integer, MSSV: idCode, FullName: name, DateOfBirth: date, Email: email, ClassId: integer };
const classroom = { ClassId: integer, ClassCode: classCode, ClassName: name };
const studentFields = { fullName: name, dateOfBirth: date, email };
const detailsExample = { fullName: 'Nguyễn An', dateOfBirth: '2005-10-15', email: 'sv011@example.test' };
const descriptions = {
    400: 'Dữ liệu không hợp lệ', 401: 'Sai thông tin đăng nhập hoặc phiên không hợp lệ',
    403: 'Không có quyền thực hiện', 404: 'Không tìm thấy trong phạm vi phụ trách',
    409: 'Trùng mã hoặc lớp vẫn còn sinh viên', 413: 'Dữ liệu quá lớn',
    415: 'Cần gửi application/json', 429: 'Quá nhiều yêu cầu đăng nhập'
};
const pathId = name => ({ name, in: 'path', required: true, schema: integer });
const tags = { auth: 'Tài khoản', teacher: 'Giảng viên', student: 'Sinh viên' };

export function createDocs(cookieName) {
    const paths = {};
    function operation(method, path, tag, summary, options = {}) {
        const { body, result, example, parameters, publicAccess, status = 200, errors = [], cookie, description } = options;
        const responses = {
            [status]: {
                description: status === 201 ? 'Đã tạo' : status === 204 ? 'Thành công' : 'Kết quả',
                ...(result && { content: json(result) }),
                ...(cookie && { headers: { 'Set-Cookie': { description: cookie, schema: string } } })
            }
        };
        for (const code of new Set([401, ...(tag !== 'auth' ? [403] : []), ...(body ? [400, 413, 415] : []), ...errors])) {
            responses[code] = { description: descriptions[code], content: json(ref('Error')) };
        }
        (paths['/api' + path] ??= {})[method] = {
            tags: [tags[tag]], summary, ...(description && { description }),
            ...(publicAccess && { security: [] }),
            ...(parameters && { parameters }),
            ...(body && { requestBody: { required: true, content: json(body, example) } }),
            responses
        };
    }

    operation('post', '/auth/login', 'auth', 'Đăng nhập bằng MSGV hoặc MSSV', {
        publicAccess: true, body: object({ code: idCode, password }),
        example: { code: 'GV001', password: 'Abc@123' }, result: ref('Profile'),
        cookie: 'JWT trong cookie HttpOnly. Trình duyệt tự lưu cookie.', errors: [403, 429],
        description: 'Dùng GV001 cho giảng viên hoặc SV001 cho sinh viên. Tài khoản mẫu dùng mật khẩu Abc@123.'
    });
    operation('post', '/auth/register', 'auth', 'Giảng viên đăng ký tài khoản sinh viên', {
        body: object({ classId: integer, mssv: idCode, ...studentFields }),
        example: { classId: 1, mssv: 'SV011', ...detailsExample },
        status: 201, result: ref('Student'), errors: [403, 404, 409]
    });
    operation('get', '/auth/me', 'auth', 'Xem hồ sơ hiện tại', { result: ref('Profile') });
    operation('post', '/auth/change-password', 'auth', 'Đổi mật khẩu và thu hồi phiên', {
        body: object({ currentPassword: password, newPassword: { ...password, minLength: 7 } }),
        status: 204, cookie: 'Xóa cookie của phiên hiện tại.', errors: [403]
    });
    operation('post', '/auth/logout', 'auth', 'Đăng xuất', {
        status: 204, cookie: 'Xóa cookie của phiên hiện tại.', errors: [403]
    });

    const classPath = '/teacher/classes/{classId}';
    const studentPath = '/teacher/students/{studentId}';
    const classId = [pathId('classId')];
    const studentId = [pathId('studentId')];
    operation('get', '/teacher/classes', 'teacher', 'Xem lớp mình phụ trách', { result: list('Class') });
    operation('post', '/teacher/classes', 'teacher', 'Tạo lớp', {
        body: object({ classCode, className: name }), example: { classCode: 'BE04', className: 'Backend 04' },
        status: 201, result: ref('Class'), errors: [409]
    });
    operation('patch', classPath, 'teacher', 'Đổi tên lớp', {
        parameters: classId, body: object({ className: name }), result: ref('Class'), errors: [404]
    });
    operation('delete', classPath, 'teacher', 'Xóa lớp trống', {
        parameters: classId, status: 204, errors: [400, 404, 409]
    });
    operation('get', classPath + '/students', 'teacher', 'Xem và tìm sinh viên trong lớp', {
        parameters: [...classId, { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 },
            description: 'Tìm theo MSSV hoặc họ tên.' }],
        result: list('Student'), errors: [400, 404]
    });
    operation('post', classPath + '/students', 'teacher', 'Thêm sinh viên vào lớp', {
        parameters: classId, body: object({ mssv: idCode, ...studentFields }),
        example: { mssv: 'SV011', ...detailsExample }, status: 201, result: ref('Student'), errors: [404, 409]
    });
    operation('patch', studentPath, 'teacher', 'Cập nhật hồ sơ sinh viên', {
        parameters: studentId, body: { ...object(studentFields), additionalProperties: false },
        example: detailsExample, result: ref('Student'), errors: [404]
    });
    operation('patch', studentPath + '/class', 'teacher', 'Chuyển sinh viên sang lớp mình phụ trách', {
        parameters: studentId, body: object({ classId: integer }), example: { classId: 2 },
        result: ref('Student'), errors: [404]
    });
    operation('delete', studentPath, 'teacher', 'Xóa sinh viên', {
        parameters: studentId, status: 204, errors: [400, 404]
    });
    operation('post', studentPath + '/reset-password', 'teacher', 'Đặt lại mật khẩu sinh viên', {
        parameters: studentId, status: 204, errors: [400, 404]
    });
    operation('get', '/student/class', 'student', 'Xem lớp và giảng viên phụ trách', { result: ref('StudentClass') });
    operation('get', '/student/classmates', 'student', 'Xem MSSV và họ tên bạn cùng lớp', { result: list('Classmate') });

    const spec = JSON.stringify({
        openapi: '3.0.3',
        info: {
            title: 'API quản lý lớp học', version: '1.1.0',
            description: 'Mở POST /api/auth/login, chọn Try it out rồi Execute. Trình duyệt sẽ gửi cookie phiên trong các yêu cầu tiếp theo. Đăng xuất trước khi đổi tài khoản.'
        },
        servers: [{ url: '/' }],
        tags: Object.values(tags).map(name => ({ name })),
        security: [{ sessionCookie: [] }],
        paths,
        components: {
            securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: cookieName,
                description: 'Cookie HttpOnly được đặt sau khi đăng nhập qua API. Trình duyệt tự quản lý cookie.' } },
            schemas: {
                Teacher: object(teacher), Student: object(student),
                Class: object({ ...classroom, TeacherId: integer }),
                Classmate: object({ MSSV: idCode, FullName: name }),
                StudentClass: object({ ...classroom, teacher: ref('Teacher') }),
                Profile: object({ role, profile: { oneOf: [ref('Teacher'), ref('Student')] } }),
                Error: object({ error: string })
            }
        }
    });
    const bundle = name => readFileSync(new URL('./swagger-ui/' + name, import.meta.url));
    const resources = new Map([
        [assets + '/swagger-ui.css', ['text/css; charset=utf-8', bundle('swagger-ui.css')]],
        [assets + '/swagger-ui-bundle.js', ['application/javascript; charset=utf-8', bundle('swagger-ui-bundle.js')]],
        ['/swagger', ['text/html; charset=utf-8', html]],
        ['/swagger-init.js', ['application/javascript; charset=utf-8', init]],
        ['/openapi.json', ['application/json; charset=utf-8', spec]]
    ]);
    return (path, res) => {
        if (path === '/' || path === '/swagger/') {
            res.writeHead(302, { Location: '/swagger' }).end();
            return true;
        }
        if (path === '/favicon.ico') {
            res.writeHead(204).end();
            return true;
        }
        const resource = resources.get(path);
        if (!resource) return false;
        res.writeHead(200, { 'Content-Type': resource[0] }).end(resource[1]);
        return true;
    };
}

