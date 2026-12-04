import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const defaultPassword = 'Abc@123';
export const db = new DatabaseSync(
    process.env.DB_PATH || fileURLToPath(new URL('./school.sqlite', import.meta.url)),
    { timeout: 5000 }
);
db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

export const one = (sql, ...values) => db.prepare(sql).get(...values);
export const all = (sql, ...values) => db.prepare(sql).all(...values);
export const run = (sql, ...values) => db.prepare(sql).run(...values);

export function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = work();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

export function hashPassword(password) {
    const salt = randomBytes(16).toString('hex');
    return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}

export function verifyPassword(password, storedHash) {
    const [salt, hex] = storedHash.split(':');
    const expected = Buffer.from(hex, 'hex');
    const actual = scryptSync(password, salt, 64);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

if (process.env.SEED_DEMO !== '0') {
    transaction(() => {
        if (one("SELECT Name FROM AppSetup WHERE Name = 'demo'")) return;
        const teachers = ['Nguyễn Minh Anh', 'Trần Hoàng Nam'].map((name, i) =>
            run('INSERT INTO Teacher (MSGV, FullName, Email, PasswordHash) VALUES (?, ?, ?, ?)',
                'GV00' + (i + 1), name, 'gv' + (i + 1) + '@example.test',
                hashPassword(defaultPassword)).lastInsertRowid);
        const classes = ['Backend 01', 'Backend 02', 'Backend 03'].map((name, i) =>
            run('INSERT INTO Class (ClassCode, ClassName, TeacherId) VALUES (?, ?, ?)',
                'BE0' + (i + 1), name, teachers[i === 2 ? 1 : 0]).lastInsertRowid);
        const names = [
            'Nguyễn Gia Bảo', 'Trần Minh Châu', 'Lê Hải Đăng', 'Phạm Khánh Linh',
            'Võ Bảo Ngọc', 'Đặng Thùy Dương', 'Bùi Đức Anh', 'Đỗ Thanh Hà',
            'Hồ Quốc Huy', 'Ngô Phương Thảo'
        ];
        names.forEach((name, i) => {
            const number = String(i + 1).padStart(3, '0');
            run(`INSERT INTO Student (MSSV, FullName, DateOfBirth, Email, PasswordHash, ClassId)
                VALUES (?, ?, ?, ?, ?, ?)`, 'SV' + number, name, '2005-04-' + String(i + 1).padStart(2, '0'),
                'sv' + number + '@example.test', hashPassword(defaultPassword), classes[i % classes.length]);
        });
        run("INSERT INTO AppSetup (Name) VALUES ('demo')");
    });
}
