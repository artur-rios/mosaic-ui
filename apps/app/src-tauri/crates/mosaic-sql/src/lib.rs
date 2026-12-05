//! The logic of Mosaic's SQL commands (`sql_execute`, `sql_batch`): queries on the SQLite pool the Tauri SQL plugin
//! holds, with the values the app's record store needs (apps/app/src/platform/tauri/sql-wire.ts is the other side).
//! The plugin's own commands answer rows as objects keyed by column (Drizzle needs arrays in select order), bind
//! every number as a real and bytes as JSON text, and run each call on any connection of the pool: here integers
//! stay integers, bytes are bytes, and a batch runs in one transaction, all or nothing.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{Sqlite, SqliteRow};
use sqlx::{AssertSqlSafe, Row, TypeInfo, ValueRef};

/// The SQL plugin's pool type, for the commands that hand it over.
pub use sqlx::SqlitePool;

/// A value as it crosses the IPC: JSON's own where JSON can carry it, else an object naming what it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Value {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    /// Bytes, in base64.
    Blob {
        blob: String,
    },
    /// An integer JavaScript's numbers cannot hold exactly, in decimal.
    BigInt {
        bigint: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Run,
    All,
    Get,
    Values,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Query {
    pub sql: String,
    pub params: Vec<Value>,
    pub method: Method,
}

/// What a query answers, as its method promises: nothing for `run`, a row or nothing for `get`, rows otherwise.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum QueryResult {
    Nothing,
    Row(Vec<Value>),
    Rows(Vec<Vec<Value>>),
}

/// A query's failure: SQLite's message, which names no parameter, or a parameter the app should never send.
#[derive(Debug)]
pub enum SqlError {
    Database(sqlx::Error),
    BadParameter(&'static str),
}

impl std::fmt::Display for SqlError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SqlError::Database(error) => write!(formatter, "{error}"),
            SqlError::BadParameter(reason) => write!(formatter, "bad parameter: {reason}"),
        }
    }
}

impl std::error::Error for SqlError {}

impl From<sqlx::Error> for SqlError {
    fn from(error: sqlx::Error) -> Self {
        SqlError::Database(error)
    }
}

/// The largest integer a JavaScript number holds exactly (Number.MAX_SAFE_INTEGER).
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// Runs one query on a connection of the pool.
pub async fn execute(pool: &SqlitePool, query: &Query) -> Result<QueryResult, SqlError> {
    run_on(pool, query).await
}

/// Runs every query in one transaction on one connection, answering each one's result: all are kept, or none.
pub async fn batch(pool: &SqlitePool, queries: &[Query]) -> Result<Vec<QueryResult>, SqlError> {
    let mut transaction = pool.begin().await?;
    let mut results = Vec::with_capacity(queries.len());
    for query in queries {
        // A failure drops the transaction, which rolls it back.
        results.push(run_on(&mut *transaction, query).await?);
    }
    transaction.commit().await?;
    Ok(results)
}

async fn run_on<'c, E>(executor: E, query: &Query) -> Result<QueryResult, SqlError>
where
    E: sqlx::Executor<'c, Database = Sqlite>,
{
    let mut statement = sqlx::query(AssertSqlSafe(query.sql.clone()));
    for param in &query.params {
        statement = match param {
            Value::Null => statement.bind(None::<i64>),
            Value::Integer(integer) => statement.bind(*integer),
            Value::Real(real) => statement.bind(*real),
            Value::Text(text) => statement.bind(text.clone()),
            Value::Blob { blob } => statement.bind(
                STANDARD
                    .decode(blob)
                    .map_err(|_| SqlError::BadParameter("bytes that are not base64"))?,
            ),
            Value::BigInt { bigint } => statement.bind(
                bigint
                    .parse::<i64>()
                    .map_err(|_| SqlError::BadParameter("an integer SQLite cannot hold"))?,
            ),
        };
    }
    Ok(match query.method {
        Method::Run => {
            statement.execute(executor).await?;
            QueryResult::Nothing
        }
        Method::Get => match statement.fetch_optional(executor).await? {
            Some(row) => QueryResult::Row(values(&row)?),
            None => QueryResult::Nothing,
        },
        Method::All | Method::Values => {
            let rows = statement.fetch_all(executor).await?;
            QueryResult::Rows(rows.iter().map(values).collect::<Result<_, _>>()?)
        }
    })
}

/// A row's values, in the order the query selected them, typed as SQLite stored each one.
fn values(row: &SqliteRow) -> Result<Vec<Value>, SqlError> {
    (0..row.len())
        .map(|index| {
            let raw = row.try_get_raw(index)?;
            if raw.is_null() {
                return Ok(Value::Null);
            }
            let kind = raw.type_info().name().to_string();
            Ok(match kind.as_str() {
                "INTEGER" => integer(row.try_get::<i64, _>(index)?),
                "REAL" => Value::Real(row.try_get::<f64, _>(index)?),
                "BLOB" => Value::Blob {
                    blob: STANDARD.encode(row.try_get::<Vec<u8>, _>(index)?),
                },
                _ => Value::Text(row.try_get::<String, _>(index)?),
            })
        })
        .collect()
}

fn integer(value: i64) -> Value {
    if value.unsigned_abs() > MAX_SAFE_INTEGER {
        Value::BigInt {
            bigint: value.to_string(),
        }
    } else {
        Value::Integer(value)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;

    static DATABASES: AtomicUsize = AtomicUsize::new(0);

    /// A pool of several connections to one database in memory, as the plugin's pool has several to its file;
    /// each test has its own database.
    async fn pool() -> SqlitePool {
        let name = DATABASES.fetch_add(1, Ordering::SeqCst);
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect(&format!("sqlite:file:mosaic-sql-test-{name}?mode=memory&cache=shared"))
            .await
            .expect("a pool");
        run(
            &pool,
            "CREATE TABLE note (id INTEGER PRIMARY KEY, title TEXT, body BLOB, score REAL)",
            vec![],
        )
        .await;
        pool
    }

    fn query(sql: &str, params: Vec<Value>, method: Method) -> Query {
        Query {
            sql: sql.to_string(),
            params,
            method,
        }
    }

    async fn run(pool: &SqlitePool, sql: &str, params: Vec<Value>) -> QueryResult {
        execute(pool, &query(sql, params, Method::Run)).await.expect("run")
    }

    #[tokio::test]
    async fn given_values_of_every_kind_when_stored_and_read_then_come_back_as_they_were() {
        // Arrange
        let pool = pool().await;
        let row = vec![
            Value::Integer(7),
            Value::Text("Title".into()),
            Value::Blob {
                blob: STANDARD.encode([0u8, 255]),
            },
            Value::Real(1.5),
        ];

        // Act
        run(
            &pool,
            "INSERT INTO note (id, title, body, score) VALUES (?, ?, ?, ?)",
            row.clone(),
        )
        .await;
        let read = execute(
            &pool,
            &query("SELECT id, title, body, score FROM note", vec![], Method::All),
        )
        .await;

        // Assert
        assert_eq!(read.expect("read"), QueryResult::Rows(vec![row]));
    }

    #[tokio::test]
    async fn given_nulls_and_large_integers_when_read_then_answers_null_and_the_integer_as_text() {
        // Arrange
        let pool = pool().await;
        run(
            &pool,
            "INSERT INTO note (id, title) VALUES (?, ?)",
            vec![
                Value::BigInt {
                    bigint: "9007199254740993".into(),
                },
                Value::Null,
            ],
        )
        .await;

        // Act
        let read = execute(&pool, &query("SELECT id, title FROM note", vec![], Method::Get)).await;

        // Assert
        assert_eq!(
            read.expect("read"),
            QueryResult::Row(vec![
                Value::BigInt {
                    bigint: "9007199254740993".into()
                },
                Value::Null
            ])
        );
    }

    #[tokio::test]
    async fn given_no_row_when_one_is_asked_for_then_answers_nothing() {
        // Arrange
        let pool = pool().await;

        // Act
        let read = execute(
            &pool,
            &query("SELECT id FROM note WHERE id = ?", vec![Value::Integer(1)], Method::Get),
        )
        .await;

        // Assert
        assert_eq!(read.expect("read"), QueryResult::Nothing);
    }

    #[tokio::test]
    async fn given_rows_when_values_are_asked_for_then_answers_them_in_select_order() {
        // Arrange
        let pool = pool().await;
        run(&pool, "INSERT INTO note (id, title) VALUES (1, 'a'), (2, 'b')", vec![]).await;

        // Act
        let read = execute(
            &pool,
            &query("SELECT title, id FROM note ORDER BY id", vec![], Method::Values),
        )
        .await;

        // Assert
        assert_eq!(
            read.expect("read"),
            QueryResult::Rows(vec![
                vec![Value::Text("a".into()), Value::Integer(1)],
                vec![Value::Text("b".into()), Value::Integer(2)],
            ])
        );
    }

    #[tokio::test]
    async fn given_a_batch_with_a_failing_query_when_run_then_keeps_none_of_it() {
        // Arrange
        let pool = pool().await;

        // Act
        let result = batch(
            &pool,
            &[
                query("INSERT INTO note (title) VALUES ('kept?')", vec![], Method::Run),
                query("INSERT INTO missing VALUES (1)", vec![], Method::Run),
            ],
        )
        .await;
        let count = execute(&pool, &query("SELECT count(*) FROM note", vec![], Method::Get)).await;

        // Assert
        assert!(result.expect_err("failed").to_string().contains("missing"));
        assert_eq!(count.expect("counted"), QueryResult::Row(vec![Value::Integer(0)]));
    }

    #[tokio::test]
    async fn given_a_batch_when_every_query_succeeds_then_answers_each_result() {
        // Arrange
        let pool = pool().await;

        // Act
        let results = batch(
            &pool,
            &[
                query(
                    "INSERT INTO note (title) VALUES (?)",
                    vec![Value::Text("x".into())],
                    Method::Run,
                ),
                query("SELECT title FROM note", vec![], Method::All),
            ],
        )
        .await;

        // Assert
        assert_eq!(
            results.expect("ran"),
            vec![
                QueryResult::Nothing,
                QueryResult::Rows(vec![vec![Value::Text("x".into())]])
            ]
        );
    }

    #[tokio::test]
    async fn given_bytes_that_are_not_base64_when_bound_then_refuses_them() {
        // Arrange
        let pool = pool().await;

        // Act
        let result = execute(
            &pool,
            &query(
                "INSERT INTO note (body) VALUES (?)",
                vec![Value::Blob {
                    blob: "not base64!".into(),
                }],
                Method::Run,
            ),
        )
        .await;

        // Assert
        assert_eq!(
            result.expect_err("refused").to_string(),
            "bad parameter: bytes that are not base64"
        );
    }

    #[tokio::test]
    async fn given_an_integer_too_large_for_sqlite_when_bound_then_refuses_it() {
        // Arrange
        let pool = pool().await;

        // Act
        let result = execute(
            &pool,
            &query(
                "SELECT ?",
                vec![Value::BigInt {
                    bigint: "99999999999999999999".into(),
                }],
                Method::Get,
            ),
        )
        .await;

        // Assert
        assert_eq!(
            result.expect_err("refused").to_string(),
            "bad parameter: an integer SQLite cannot hold"
        );
    }

    #[tokio::test]
    async fn given_the_plugins_sqlite_when_an_fts5_table_is_searched_then_it_matches_without_case_or_accents() {
        // Arrange: the search index's table as the app's migration makes it (UC-22).
        let pool = pool().await;
        run(
            &pool,
            "CREATE VIRTUAL TABLE note_search USING fts5(title, folder, body, \
             tokenize = 'unicode61 remove_diacritics 2')",
            vec![],
        )
        .await;
        run(
            &pool,
            "INSERT INTO note_search (rowid, title, folder, body) VALUES (1, ?, '', ?)",
            vec![Value::Text("Café".into()), Value::Text("Über den Fluss".into())],
        )
        .await;

        // Act
        let found = execute(
            &pool,
            &query(
                "SELECT rowid, highlight(note_search, 2, '[', ']') FROM note_search \
                 WHERE note_search MATCH ? ORDER BY bm25(note_search)",
                vec![Value::Text("\"cafe\"* \"UBER\"*".into())],
                Method::All,
            ),
        )
        .await;

        // Assert
        assert_eq!(
            found.expect("found"),
            QueryResult::Rows(vec![vec![Value::Integer(1), Value::Text("[Über] den Fluss".into())]])
        );
    }

    #[test]
    fn given_the_wire_format_when_parsed_and_answered_then_matches_what_the_app_sends_and_reads() {
        // Arrange
        let json = r#"{"sql":"SELECT ?","params":[null,1,1.5,"t",{"blob":"AQ=="},{"bigint":"12"}],"method":"get"}"#;

        // Act
        let parsed: Query = serde_json::from_str(json).expect("parsed");
        let answered = serde_json::to_string(&[
            QueryResult::Nothing,
            QueryResult::Row(vec![Value::Integer(1)]),
            QueryResult::Rows(vec![vec![Value::Blob { blob: "AQ==".into() }]]),
        ])
        .expect("serialized");

        // Assert
        assert_eq!(
            parsed.params,
            vec![
                Value::Null,
                Value::Integer(1),
                Value::Real(1.5),
                Value::Text("t".into()),
                Value::Blob { blob: "AQ==".into() },
                Value::BigInt { bigint: "12".into() }
            ]
        );
        assert_eq!(parsed.method, Method::Get);
        assert_eq!(answered, r#"[null,[1],[[{"blob":"AQ=="}]]]"#);
    }
}
