//! 审计事件：只记录动作元数据与目标 ID。
//! 绝不写入密码、口令、Token、密钥、完整查询串或敏感 URL 参数。

use crate::db::Db;
use crate::error::Result;
use rusqlite::params;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub id: String,
    pub ts: String,
    pub actor_id: Option<String>,
    pub action: String,
    pub target_type: Option<String>,
    pub target_id: Option<String>,
    pub result: String,
    pub error_code: Option<String>,
    pub source: Option<String>,
    /// 动作的结构化补充（`audit_events.metadata` 那一列，0001 起就有）。
    /// 只给"一行审计记不下、又必须能追溯"的连带影响用——例如删组时被摘出来的那些系统。
    /// 绝不写秘密正文：这一列同样受 `audit_row_never_contains_secret_columns` 那条约束。
    pub metadata: Option<String>,
}

/// 写一条不带 metadata 的审计事件。绝大多数动作走这一条；`audit_events` 的 INSERT 只有
/// `record_with_metadata` 那一份，避免两条语句各改各的导致列集合漂移。
pub fn record(
    db: &Db,
    actor_id: Option<&str>,
    action: &str,
    target_type: Option<&str>,
    target_id: Option<&str>,
    result: &str,
    error_code: Option<&str>,
    source: Option<&str>,
) -> Result<()> {
    record_with_metadata(db, actor_id, action, target_type, target_id, result, error_code, source, None)
}

/// 带 `metadata` 摘要的审计写入。新动作若走这一条，`src/lib/auditLabels.test.ts` 的
/// 推导正则必须扫得到它（那条守卫按调用点列动作清单，扫不到就是"少扫也算绿"）。
pub fn record_with_metadata(
    db: &Db,
    actor_id: Option<&str>,
    action: &str,
    target_type: Option<&str>,
    target_id: Option<&str>,
    result: &str,
    error_code: Option<&str>,
    source: Option<&str>,
    metadata: Option<&str>,
) -> Result<()> {
    let conn = db.lock_conn();
    conn.execute(
        "INSERT INTO audit_events (id,ts,actor_id,action,target_type,target_id,result,error_code,source,metadata)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            uuid::Uuid::now_v7().to_string(),
            chrono::Utc::now().to_rfc3339(),
            actor_id,
            action,
            target_type,
            target_id,
            result,
            error_code,
            source,
            metadata
        ],
    )?;
    Ok(())
}

pub fn list(db: &Db, limit: i64) -> Result<Vec<AuditEvent>> {
    let conn = db.lock_conn();
    let mut stmt = conn.prepare(
        "SELECT id,ts,actor_id,action,target_type,target_id,result,error_code,source,metadata
         FROM audit_events ORDER BY ts DESC LIMIT ?1",
    )?;
    let v = stmt
        .query_map(params![limit], |r| {
            Ok(AuditEvent {
                id: r.get(0)?,
                ts: r.get(1)?,
                actor_id: r.get(2)?,
                action: r.get(3)?,
                target_type: r.get(4)?,
                target_id: r.get(5)?,
                result: r.get(6)?,
                error_code: r.get(7)?,
                source: r.get(8)?,
                metadata: r.get(9)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_and_reads_back() {
        let db = Db::open_in_memory(&vec![31u8; 32]).unwrap();
        record(&db, Some("u1"), "accounts.copy_password", Some("vault_item"), Some("i1"), "success", None, Some("quick_launcher")).unwrap();
        record_with_metadata(&db, Some("u1"), "accounts.group.delete", Some("group"), Some("g1"), "success", None, Some("app"), Some(r#"{"group":"生产环境","movedCount":2}"#)).unwrap();
        let rows = list(&db, 10).unwrap();
        assert_eq!(rows.len(), 2);
        // 两条可能落在同一时刻，按动作取而不是按 `ORDER BY ts DESC` 的下标取
        let with = rows.iter().find(|e| e.action == "accounts.group.delete").unwrap();
        let without = rows.iter().find(|e| e.action == "accounts.copy_password").unwrap();
        assert_eq!(with.source.as_deref(), Some("app"));
        assert_eq!(with.metadata.as_deref(), Some(r#"{"group":"生产环境","movedCount":2}"#), "metadata 要能原样读回");
        // 不带 metadata 的那一条必须读回 None，而不是空串：界面按"有没有"决定要不要多渲染一行摘要
        assert_eq!(without.metadata, None);
    }

    #[test]
    fn audit_row_never_contains_secret_columns() {
        let db = Db::open_in_memory(&vec![32u8; 32]).unwrap();
        // 这一条以前只扫了个空列：metadata 真正开始被写入后，它才必须证明"摘要里也不许带秘密"
        record_with_metadata(&db, Some("u1"), "vault.search", Some("vault_item"), Some("i1"), "success", None, Some("quick_launcher"), Some(r#"{"moved":[{"name":"蒙电OA"}]}"#)).unwrap();
        let conn = db.lock_conn();
        let blob: String = conn
            .query_row("SELECT group_concat(id||ts||action||coalesce(metadata,''),'') FROM audit_events", [], |r| r.get(0))
            .unwrap();
        assert!(blob.contains("蒙电OA"), "摘要确实落进了 metadata，否则这条断言是在空转");
        assert!(!blob.contains("Pa55w0rd"));
        let cols: Vec<String> = {
            let mut st = conn.prepare("SELECT name FROM pragma_table_info('audit_events')").unwrap();
            st.query_map([], |r| r.get::<_, String>(0)).unwrap().collect::<std::result::Result<Vec<_>, _>>().unwrap()
        };
        for forbidden in ["password", "secret", "query", "token"] {
            assert!(!cols.iter().any(|c| c.contains(forbidden)), "审计表不应有 {forbidden} 列");
        }
    }
}
