const initSql = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS courses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    semester TEXT,
    major TEXT,
    teacher TEXT,
    added_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    pinned_at TEXT
  );

  CREATE TABLE IF NOT EXISTS materials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    stored_path TEXT NOT NULL,
    original_name TEXT,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    extract_status TEXT NOT NULL DEFAULT 'pending',
    extract_text TEXT,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_courses_pinned ON courses(pinned_at);
  CREATE INDEX IF NOT EXISTS idx_materials_course_id ON materials(course_id);
  CREATE INDEX IF NOT EXISTS idx_materials_category ON materials(category);

  -- 知识图谱：生成状态
  CREATE TABLE IF NOT EXISTS knowledge_graph_status (
    material_id INTEGER PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending',
    error_msg TEXT,
    generated_at TEXT,
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE CASCADE
  );

  -- 知识大纲表（树形结构）
  CREATE TABLE IF NOT EXISTS knowledge_outline (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id INTEGER NOT NULL,
    parent_id INTEGER,
    level INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT,
    order_num INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE CASCADE,
    FOREIGN KEY(parent_id) REFERENCES knowledge_outline(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_knowledge_outline_material ON knowledge_outline(material_id);
  CREATE INDEX IF NOT EXISTS idx_knowledge_outline_parent ON knowledge_outline(parent_id);

  -- 知识库切块（RAG 主数据）
  CREATE TABLE IF NOT EXISTS kb_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id INTEGER NOT NULL,
    course_id INTEGER NOT NULL,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    token_estimate INTEGER DEFAULT 0,
    quality_score REAL DEFAULT 0.0,
    cards_generated INTEGER NOT NULL DEFAULT 0,
    generated_at TEXT,
    source_type TEXT NOT NULL DEFAULT 'extract_text',
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE CASCADE,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE,
    UNIQUE(material_id, chunk_index)
  );

  CREATE INDEX IF NOT EXISTS idx_kb_chunks_material ON kb_chunks(material_id);
  CREATE INDEX IF NOT EXISTS idx_kb_chunks_course ON kb_chunks(course_id);

  CREATE TABLE IF NOT EXISTS kb_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    material_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_msg TEXT,
    chunk_count INTEGER DEFAULT 0,
    started_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    finished_at TEXT,
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_kb_jobs_material ON kb_jobs(material_id);
  CREATE INDEX IF NOT EXISTS idx_kb_jobs_status ON kb_jobs(status);

  -- 艾宾浩斯卡片与复习记录（SM-2）
  CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER,
    material_id INTEGER,
    front TEXT NOT NULL,
    back TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'manual',
    source_ref TEXT,
    queue_pos INTEGER,
    mastered_count INTEGER NOT NULL DEFAULT 0,
    ease_factor REAL NOT NULL DEFAULT 2.5,
    stability REAL NOT NULL DEFAULT 0.0,
    interval_days INTEGER NOT NULL DEFAULT 1,
    repetitions INTEGER NOT NULL DEFAULT 0,
    due_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    last_reviewed_at TEXT,
    lapse_count INTEGER NOT NULL DEFAULT 0,
    graduated INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE SET NULL,
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_cards_due_at ON cards(due_at);
  CREATE INDEX IF NOT EXISTS idx_cards_course ON cards(course_id);

  CREATE TABLE IF NOT EXISTS card_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id INTEGER NOT NULL,
    rating TEXT NOT NULL,
    quality INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    interval_days INTEGER NOT NULL,
    ease_factor REAL NOT NULL,
    FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_card_reviews_card ON card_reviews(card_id);

  -- 模考试卷与题目
  CREATE TABLE IF NOT EXISTS exam_papers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL,
    scope_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_exam_papers_course ON exam_papers(course_id);

  CREATE TABLE IF NOT EXISTS exam_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id INTEGER NOT NULL,
    material_id INTEGER,
    question_type TEXT NOT NULL,
    question_text TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    answer TEXT NOT NULL,
    explanation TEXT,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(paper_id) REFERENCES exam_papers(id) ON DELETE CASCADE,
    FOREIGN KEY(material_id) REFERENCES materials(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_exam_questions_paper ON exam_questions(paper_id);

  CREATE TABLE IF NOT EXISTS exam_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id INTEGER NOT NULL,
    course_id INTEGER NOT NULL,
    total INTEGER NOT NULL,
    correct INTEGER NOT NULL,
    wrong INTEGER NOT NULL,
    score REAL NOT NULL,
    submitted_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(paper_id) REFERENCES exam_papers(id) ON DELETE CASCADE,
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_exam_attempts_paper ON exam_attempts(paper_id);
  CREATE INDEX IF NOT EXISTS idx_exam_attempts_course ON exam_attempts(course_id);

  -- 应用级键值（如每日任务上次运行日期）
  CREATE TABLE IF NOT EXISTS app_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
  );

  -- 备考日历：考试事件
  CREATE TABLE IF NOT EXISTS exams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '期末',
    exam_date TEXT NOT NULL,            -- YYYY-MM-DD（本地日期）
    daily_target INTEGER,               -- 可空：留空则按公式自动算
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_exams_course ON exams(course_id);
  CREATE INDEX IF NOT EXISTS idx_exams_date ON exams(exam_date);
  CREATE INDEX IF NOT EXISTS idx_exams_archived ON exams(archived);

  -- AI 伴读：会话与多轮消息
  CREATE TABLE IF NOT EXISTS chat_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id INTEGER,
    title TEXT NOT NULL DEFAULT '新对话',
    material_ids_json TEXT NOT NULL DEFAULT '[]',
    model TEXT,
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    citations_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
    FOREIGN KEY(session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_chat_sessions_course ON chat_sessions(course_id);
  CREATE INDEX IF NOT EXISTS idx_chat_sessions_updated ON chat_sessions(updated_at);
  CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id);
`;

function initDb(db) {
  db.exec(initSql);

  try {
    const hasColumn = (table, column) => {
      const escapedTable = String(table).replace(/'/g, "''");
      const rows = db.exec(`PRAGMA table_info('${escapedTable}')`);
      if (!rows || !rows.length) return false;
      const result = rows[0];
      const nameIdx = result.columns.indexOf('name');
      if (nameIdx < 0) return false;
      return result.values.some((row) => String(row[nameIdx]) === column);
    };

    if (!hasColumn('cards', 'queue_pos')) {
      db.exec('ALTER TABLE cards ADD COLUMN queue_pos INTEGER;');
    }
    if (!hasColumn('cards', 'mastered_count')) {
      db.exec('ALTER TABLE cards ADD COLUMN mastered_count INTEGER NOT NULL DEFAULT 0;');
    }
    if (!hasColumn('kb_chunks', 'cards_generated')) {
      db.exec('ALTER TABLE kb_chunks ADD COLUMN cards_generated INTEGER NOT NULL DEFAULT 0;');
    }
    if (!hasColumn('kb_chunks', 'generated_at')) {
      db.exec('ALTER TABLE kb_chunks ADD COLUMN generated_at TEXT;');
    }
    if (!hasColumn('kb_chunks', 'exam_gen_count')) {
      db.exec('ALTER TABLE kb_chunks ADD COLUMN exam_gen_count INTEGER NOT NULL DEFAULT 0;');
    }
    if (!hasColumn('exam_attempts', 'answers_json')) {
      db.exec("ALTER TABLE exam_attempts ADD COLUMN answers_json TEXT NOT NULL DEFAULT '[]';");
    }
    if (!hasColumn('cards', 'graduated')) {
      db.exec('ALTER TABLE cards ADD COLUMN graduated INTEGER NOT NULL DEFAULT 0;');
    }
    if (!hasColumn('cards', 'stability')) {
      db.exec("ALTER TABLE cards ADD COLUMN stability REAL NOT NULL DEFAULT 0.0;");
      // Initialize stability from existing ease_factor for cards that had SM-2 data
      db.exec("UPDATE cards SET stability = COALESCE(CAST(ease_factor AS REAL), 0.0) WHERE stability = 0.0 AND ease_factor IS NOT NULL AND CAST(ease_factor AS REAL) > 1.0;");
      // For new-style: convert ease_factor 2.5 (default) to stability 0.0
      db.exec("UPDATE cards SET stability = 0.0 WHERE stability > 1.0;");
    }

    db.exec('CREATE INDEX IF NOT EXISTS idx_cards_queue_pos ON cards(queue_pos);');
    db.exec('CREATE INDEX IF NOT EXISTS idx_kb_chunks_cards_generated ON kb_chunks(cards_generated);');
    db.exec('CREATE INDEX IF NOT EXISTS idx_cards_graduated ON cards(graduated);');

    const queueRows = db.exec('SELECT id FROM cards ORDER BY COALESCE(queue_pos, 2147483647), id ASC;');
    if (queueRows && queueRows.length) {
      const idIdx = queueRows[0].columns.indexOf('id');
      if (idIdx >= 0) {
        const updateStmt = db.prepare('UPDATE cards SET queue_pos = ?, mastered_count = COALESCE(mastered_count, 0) WHERE id = ?');
        try {
          let pos = 1;
          queueRows[0].values.forEach((row) => {
            updateStmt.run([pos, Number(row[idIdx])]);
            pos += 1;
          });
        } finally {
          updateStmt.free();
        }
      }
    }
  } catch (_e) {
    // eslint-disable-next-line no-console
    console.warn('[db] schema migration skipped due to error');
  }

  // FTS5 is optional for MVP correctness; if it fails, the app still works with non-FTS searches later.
  // We keep it here so `search-fts` can be implemented without rethinking the DB.
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
        content,
        content='kb_chunks',
        content_rowid='id'
      );

      CREATE TRIGGER IF NOT EXISTS kb_chunks_fts_ai AFTER INSERT ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(rowid, content) VALUES (new.id, COALESCE(new.content, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS kb_chunks_fts_au AFTER UPDATE ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, content)
        VALUES('delete', old.id, old.content);
        INSERT INTO kb_chunks_fts(rowid, content) VALUES (new.id, COALESCE(new.content, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS kb_chunks_fts_ad AFTER DELETE ON kb_chunks BEGIN
        INSERT INTO kb_chunks_fts(kb_chunks_fts, rowid, content)
        VALUES('delete', old.id, old.content);
      END;
    `);
  } catch (_e) {
    // eslint-disable-next-line no-console
    console.warn('[db] FTS5 init failed; continuing without FTS.');
  }
}

module.exports = { initDb };

