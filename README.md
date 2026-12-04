# Backend quản lý lớp học

API REST dùng Node.js 24 trở lên và SQLite tích hợp trong Node.js. Có sẵn 2 giảng viên, 3 lớp và 10 sinh viên. Cơ sở dữ liệu tạo tự động khi chạy lần đầu. Không cần cài gói npm.

## Chạy trên PowerShell

Giải nén ZIP, mở PowerShell tại thư mục chứa `server.mjs`, rồi chạy:

```powershell
node server.mjs
```

Địa chỉ mặc định là `http://127.0.0.1:3000`. Tệp `school.sqlite` nằm cùng thư mục với mã nguồn. Có thể đặt `DB_PATH` để chọn tệp khác và `PORT` để đổi cổng. Hai giảng viên có mã `GV001`, `GV002`. Sinh viên có mã từ `SV001` đến `SV010`. Mật khẩu mẫu là `Abc@123`.

```powershell
$base = 'http://127.0.0.1:3000/api'
$credentials = @{ code = 'GV001'; password = 'Abc@123' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body $credentials -SessionVariable school
Invoke-RestMethod -Uri "$base/teacher/classes" -WebSession $school
Invoke-RestMethod -Method Post -Uri "$base/auth/logout" -WebSession $school
```

Trong Postman, gửi body dạng raw JSON và để Postman quản lý cookie. Trên trình duyệt, gọi API từ cùng nguồn để cookie được gửi tự động. Phản hồi đăng nhập chứa vai trò và hồ sơ, còn JWT được gửi qua cookie HttpOnly có SameSite=Strict. Phiên hết hạn sau một giờ. Đổi mật khẩu hoặc đặt lại mật khẩu sẽ thu hồi mọi phiên của tài khoản đó.

## Thử API trên Swagger

1. Mở http://127.0.0.1:3000/swagger trong Chrome. Swagger UI đi kèm mã nguồn và chạy cả khi máy không có Internet.
2. Mở **Tài khoản → POST /api/auth/login → Try it out → Execute**. Dữ liệu mẫu có sẵn mã GV001 và mật khẩu Abc@123.
3. Mở **Giảng viên → GET /api/teacher/classes → Try it out → Execute**. Kết quả mẫu có hai lớp BE01 và BE02.
4. Để thử vai trò sinh viên, chạy **POST /api/auth/logout**, sau đó đăng nhập SV001 và thử các API nhóm **Sinh viên**.

Cookie HttpOnly được trình duyệt lưu và gửi tự động trong cùng nguồn. Tài liệu OpenAPI 3.0.3 có tại /openapi.json. Mã Swagger UI 5.31.0 và giấy phép Apache 2.0 nằm trong thư mục swagger-ui.

## Danh sách API

Mọi đường dẫn dưới đây bắt đầu bằng `/api`. Các trường trong cột JSON đều bắt buộc. Hai đường dẫn thêm sinh viên dùng chung nghiệp vụ. ID trong URL và `classId` trong JSON là ID số.

| Phương thức và đường dẫn | Ai được dùng | JSON hoặc dữ liệu trả về |
|---|---|---|
| `POST /auth/login` | Khách | `code`, `password`. Tự nhận diện vai trò theo MSGV hoặc MSSV. |
| `POST /auth/register` | Giảng viên | `classId`, `mssv`, `fullName`, `dateOfBirth`, `email`. |
| `GET /auth/me` | Đã đăng nhập | Hồ sơ và vai trò hiện tại. |
| `POST /auth/change-password` | Đã đăng nhập | `currentPassword`, `newPassword` (7–128 ký tự). Đăng nhập lại sau khi đổi. |
| `POST /auth/logout` | Đã đăng nhập | Thu hồi phiên hiện tại và xóa cookie. |
| `GET /teacher/classes` | Giảng viên | Danh sách lớp mình phụ trách. |
| `POST /teacher/classes` | Giảng viên | `classCode`, `className`. |
| `PATCH /teacher/classes/:classId` | Giảng viên | `className`. |
| `DELETE /teacher/classes/:classId` | Giảng viên | Xóa lớp khi lớp đã trống. |
| `GET /teacher/classes/:classId/students?q=...` | Giảng viên | Danh sách sinh viên. `q` là từ khóa tùy chọn, tìm theo MSSV hoặc họ tên, có phân biệt dấu tiếng Việt. |
| `POST /teacher/classes/:classId/students` | Giảng viên | `mssv`, `fullName`, `dateOfBirth`, `email`. |
| `PATCH /teacher/students/:studentId` | Giảng viên | `fullName`, `dateOfBirth`, `email`. |
| `PATCH /teacher/students/:studentId/class` | Giảng viên | `classId` của lớp đích cùng giảng viên phụ trách. |
| `DELETE /teacher/students/:studentId` | Giảng viên | Xóa tài khoản sinh viên. |
| `POST /teacher/students/:studentId/reset-password` | Giảng viên | Đặt lại mật khẩu về giá trị ban đầu. |
| `GET /student/class` | Sinh viên | Lớp hiện tại và giảng viên phụ trách. |
| `GET /student/classmates` | Sinh viên | MSSV và họ tên của các bạn cùng lớp. |

Ngày sinh dùng dạng `YYYY-MM-DD`. Ví dụ body đăng ký khi giảng viên phụ trách lớp có ID 1:

```json
{
  "classId": 1,
  "mssv": "SV011",
  "fullName": "Nguyễn An",
  "dateOfBirth": "2005-10-15",
  "email": "sv011@example.test"
}
```

API trả 201 khi tạo, 204 khi thao tác thành công và không có nội dung, 401 khi thiếu phiên hợp lệ hoặc sai thông tin đăng nhập, 403 khi sai vai trò, 404 khi tài nguyên không thuộc phạm vi phụ trách, và 409 khi trùng mã hoặc xóa lớp còn sinh viên. Mật khẩu lưu dưới dạng băm scrypt với salt riêng. SQL dùng tham số và các truy vấn phản hồi chọn riêng những trường được phép trả về.

## Cấu hình

Mặc định khóa ký JWT được tạo ngẫu nhiên lúc khởi động. Đặt `JWT_SECRET` (ít nhất 32 byte, chọn ngẫu nhiên) nếu muốn giữ phiên qua lần khởi động lại. Khi triển khai qua HTTPS, đặt `COOKIE_SECURE=1`. Khởi tạo cơ sở dữ liệu mới với `SEED_DEMO=0` để bỏ qua dữ liệu mẫu khi dùng dữ liệu riêng.


Nếu proxy đổi header Host, đặt APP_ORIGIN thành địa chỉ bên ngoài mà trình duyệt mở, ví dụ https://school.example.test, để API chấp nhận các yêu cầu Swagger cùng nguồn.

## Kiểm thử tự động

Chạy `node test.mjs` để kiểm tra Swagger, xác thực, phân quyền, các thao tác giảng viên và sinh viên, kiểm tra dữ liệu đầu vào và thu hồi phiên. Bộ kiểm thử khởi động server trên cổng ngẫu nhiên và dùng cơ sở dữ liệu SQLite tạm.