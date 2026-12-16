function createBookRequests(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS book_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id INTEGER NOT NULL,
            book_id INTEGER NOT NULL,
            request_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            status TEXT NOT NULL DEFAULT 'Pending'
                CHECK (status IN ('Pending', 'Approved', 'Rejected')),
            processed_at DATETIME,
            FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE RESTRICT,
            CHECK (
                (status = 'Pending' AND processed_at IS NULL) OR
                (status IN ('Approved', 'Rejected') AND processed_at IS NOT NULL)
            )
        );

        CREATE INDEX IF NOT EXISTS idx_book_requests_student_id
            ON book_requests(student_id);
        CREATE INDEX IF NOT EXISTS idx_book_requests_status_date
            ON book_requests(status, request_date);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_book_requests_pending_student_book
            ON book_requests(student_id, book_id)
            WHERE status = 'Pending';
    `);
}

module.exports = {
    version: 4,
    name: "004-book-requests",
    up: createBookRequests
};
