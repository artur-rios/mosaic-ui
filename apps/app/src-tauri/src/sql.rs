//! `sql_execute` and `sql_batch`: queries on the database the SQL plugin opened (`Database.load`), with the values
//! and transactions the app's record store needs (crates/mosaic-sql).

use mosaic_sql::{Query, QueryResult};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

async fn pool(instances: &DbInstances, db: &str) -> Result<mosaic_sql::SqlitePool, String> {
    // Only the plugin's `sqlite` feature is on, so a loaded database is a SQLite pool.
    let instances = instances.0.read().await;
    let Some(DbPool::Sqlite(pool)) = instances.get(db) else {
        return Err(format!("{db} is not loaded"));
    };
    Ok(pool.clone())
}

#[tauri::command]
pub async fn sql_execute(instances: State<'_, DbInstances>, db: String, query: Query) -> Result<QueryResult, String> {
    let pool = pool(&instances, &db).await?;
    mosaic_sql::execute(&pool, &query)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn sql_batch(
    instances: State<'_, DbInstances>,
    db: String,
    queries: Vec<Query>,
) -> Result<Vec<QueryResult>, String> {
    let pool = pool(&instances, &db).await?;
    mosaic_sql::batch(&pool, &queries)
        .await
        .map_err(|error| error.to_string())
}
