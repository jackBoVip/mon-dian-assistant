//! 全局快捷启动器命令。它与主界面共用同一套授权路径（`authorize` + RBAC + ACL），
//! 不存在任何绕过权限的特权 API。

use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager};

use super::{action_policy, audit, extension_gate, ActionReply, Result, SearchReply};
use crate::commands::accounts::doc_of;
use crate::db::repo;
use crate::error::AppError;
use crate::external_tools::{self, Kind};
use crate::quick_launcher::{self, actions as ql, parser, query as qlq, shortcut, QuickAction, QuickSource};
use crate::rbac::perm;
use crate::rbac;
use crate::settings;
use crate::state::AppCore;

const SEARCH_LIMIT: usize = 50;

/// 浮层「打开这一条」落到主窗的那枚事件名。**前端 `src/components/AppShell.tsx` 里必须是同一枚
/// 字面量**——`ipcContract.test.ts` 有一条专门比两侧同源，因为这类跨窗动作坏起来都是
/// "命令全绿、点了没反应"（交付方 2026-10-20 报的正是这个）。
pub const OPEN_DETAIL_EVENT: &str = "launcher://open-detail";

/// 导航载荷：`page` 决定主窗切到哪一页，其余键按页给。
///
/// 键名与前端 `LauncherNavPayload` 同形（camelCase），两侧都在这条测试里被钉住。
///
/// 账号那一条带的 `keyword` 是**这一条凭据的别名**，不是浮层里那次搜索的原串：主窗右栏的关键字
/// 只匹配 `accountAlias` 与脱敏用户名，而浮层的查询可能命中系统名、地址、标签、分组——把原串搬过去
/// 大概率筛出一张空表。别名正是那一列显示的名字，所以筛完剩的就是用户点的那一条。
/// 其余四页不需要关键字：它们按 id 选中，页内的筛选框保持原样。
fn account_nav_payload(target_id: &str, item_id: &str, keyword: &str) -> serde_json::Value {
    serde_json::json!({ "page": "accounts", "targetId": target_id, "itemId": item_id, "keyword": keyword })
}

fn note_nav_payload(note_id: &str) -> serde_json::Value {
    serde_json::json!({ "page": "notes", "noteId": note_id })
}

fn tool_nav_payload(page_id: &str) -> serde_json::Value {
    serde_json::json!({ "page": "html", "pageId": page_id })
}

/// 题库的落点坐标是 `(libraryId, seq)`：`seq` 是题在该库内的序号，落点页用它算出该翻到第几页。
/// `questionId` 一起带上，用来在翻到的那一页里认出高亮的是哪一行。
fn quiz_nav_payload(library_id: &str, question_id: &str, seq: i64) -> serde_json::Value {
    serde_json::json!({ "page": "quiz", "libraryId": library_id, "questionId": question_id, "seq": seq })
}

fn task_nav_payload(task_key: &str, env: &str) -> serde_json::Value {
    serde_json::json!({ "page": "tasks", "taskKey": task_key, "env": env })
}

/// 浮层执行完一条动作之后的收尾。判据只看回执本身，不另建一张"动作元数据表"——
/// 规则一共就三条，建成表反而是多余的间接层。
enum FollowUp {
    /// 要在浮层里接着选（无默认账号时给出的候选列表）：留着浮层，回执也留在原地。
    Keep,
    /// 已经把用户带到别处（浏览器 / 终端 / 数据库工具 / 主窗导航）：只收浮层。
    /// 浮层是置顶窗，不收起它就压在刚打开的应用上面——这正是交付方报的那件事。
    Hide,
    /// 用户哪儿也没去（复制用户名/密码、设为默认），或这次**没成功**（降级、拒绝）：
    /// 收浮层并把主窗带到前台。不raise主窗的话，回执就只剩一个已经消失的浮层可说，
    /// 等于"点了没反应还什么都看不见"（交付方 2026-10-20 报过的同一类症状）。
    HideAndRaiseMain,
}

fn follow_up(reply: &ActionReply) -> FollowUp {
    if reply.candidates.is_some() {
        return FollowUp::Keep;
    }
    // 失败与降级优先于"用户去了哪儿"：这类回执必须被看到，不然现场只能靠猜
    if !reply.ok {
        return FollowUp::HideAndRaiseMain;
    }
    match reply.action.as_str() {
        "copy_username" | "copy_password" | "set_default" => FollowUp::HideAndRaiseMain,
        _ => FollowUp::Hide,
    }
}

/// 浮层收起后，把那条回执转给主窗的 toast 通道。
///
/// 只在 `HideAndRaiseMain` 这一支发：那类动作没有把用户带离本应用，提示必须被看见。
/// `Hide` 那一支不发——用户已经在浏览器里了，主窗背后多一条 toast 只是噪音。
pub const ACTION_NOTE_EVENT: &str = "launcher://action-note";

fn emit_action_note(app: &AppHandle, reply: &ActionReply) {
    if reply.message.is_empty() {
        return;
    }
    let _ = app.emit(
        ACTION_NOTE_EVENT,
        serde_json::json!({ "ok": reply.ok, "action": reply.action, "message": reply.message }),
    );
}

/// 把主窗带回前台（可能被最小化过）。收起浮层与它是两件事，分开写才好复用。
fn focus_main(app: &AppHandle) -> Result<()> {
    let main = app.get_webview_window("main").ok_or(AppError::NotFound)?;
    let _ = main.unminimize();
    main.show().map_err(|e| AppError::internal("主窗口显示", &e))?;
    let _ = main.set_focus();
    Ok(())
}

/// 把浮层点中的那一条交到主窗手上：收起浮层 → 主窗回到前台 → 发导航事件。
///
/// 浮层是置顶窗，不收起它就会压在应用上面；主窗可能被最小化，所以 unminimize 也要来一下。
fn reveal_in_main(app: &AppHandle, payload: serde_json::Value) -> Result<()> {
    crate::launcher::show_or_hide(app, false)?;
    focus_main(app)?;
    let _ = app.emit(OPEN_DETAIL_EVENT, payload);
    Ok(())
}

#[tauri::command]
pub fn quick_search(query: String) -> Result<SearchReply> {
    let core = crate::state::core();
    let started = Instant::now();
    let limit = settings::get_i64(&core.db, "quick_launcher_result_limit", 20).clamp(1, SEARCH_LIMIT as i64) as usize;
    // 每次请求都读：管理员把开关关掉后，空输入的推荐结果必须立刻消失，不能等到重启
    let show_recent = settings::get_bool(&core.db, "quick_launcher_show_recent", true);
    // 需求 line 294 的"最近使用/收藏"这一档同级微调同样由设置决定，同样每次请求都读
    let rank_recent = settings::get_bool(&core.db, "quick_launcher_rank_recent_favorite", true);
    // 未解锁：只回解锁提示，绝不返回任何缓存结果。
    // 笔记/题库/工具/任务这四类也存在同一份整库加密的 vault.db 里，锁定时同样读不到——
    // 所以这次扩展没有新增任何"锁着也能查"的通道，一条都不需要。
    if !core.vault.is_unlocked() {
        return Ok(SearchReply { locked: true, results: vec![], syntax_error: None, vault_only: false, elapsed_ms: started.elapsed().as_micros(), indexed: 0 });
    }
    let user = core.check_session()?;
    // 审查 F9：索引改成写后置脏、读前重建。搜索是这条链上唯一的读侧，
    // 所以"刚改完别名立刻搜不到"这种事不会发生。
    core.ensure_index_fresh()?;
    rbac::require(&core.db, &user, perm::MENU_QUICK_LAUNCHER)?;

    // 解析只做一次：保险库那一条腿用它匹配，扇出与否的判据（字段限定/多条件）也读它
    let parsed = match parser::parse(&query) {
        Ok(p) => p,
        Err(AppError::QuerySyntax(_)) => {
            return Ok(SearchReply {
                locked: false,
                results: vec![],
                // 不回显原文，只说明哪里不合法
                syntax_error: Some("查询串无法解析：请检查引号是否闭合，或字段名前是否拼写正确（例如 系统: 、地址: 、账号别名: ）。".to_string()),
                vault_only: false,
                elapsed_ms: started.elapsed().as_micros(),
                indexed: 0,
            })
        }
        Err(e) => return Err(e),
    };

    let policy = action_policy(&core);
    let ext = extension_gate(&core);
    // 保险库那一条腿只碰内存索引；四类查询碰数据库，必须在 with_index 回调**外面**跑，
    // 回调里回碰 vault 状态或数据库锁会同线程死锁（见 auth/session.rs 的说明）。
    let account_hits = core.vault.with_index(|idx| qlq::search_vault(idx, &parsed, limit, ext, &policy, show_recent, rank_recent))?;
    let indexed = core.vault.with_index(|i| i.len()).unwrap_or(0);

    let mut hits: Vec<qlq::QuickHit> = account_hits.into_iter().map(qlq::QuickHit::Account).collect();
    // 扇不扇出只有一个判据（字段限定、多条件、空输入都挡下），词就是那个唯一条件
    if let Some(term) = qlq::fan_out_term(&parsed) {
        hits.extend(crate::quick_launcher::sources::search_sources(&core.db, &user, term, limit.min(qlq::PER_SOURCE_LIMIT))?);
    }
    let vault_only = qlq::is_vault_only(&parsed);
    let results = qlq::merge_ranked(hits, limit);

    Ok(SearchReply { locked: false, results, syntax_error: None, vault_only, elapsed_ms: started.elapsed().as_micros(), indexed })
}

/// 浮层里非账号那四类的 Enter：把这一条落到主窗对应的页面。
///
/// 客户端只交回 `source` 与一个 id，落点坐标由后端现查（题在哪份库、第几序号），
/// 不接受前端自报归属；权限也在这里重新判一遍——搜索结果能列出来不代表你现在还有权看，
/// 管理员可能在你输入这几秒里把权限撤了。
///
/// 账号那一类不在这里：它的动作集（打开/填充/复制/设为默认/查看详情）由 `quick_action` 负责，
/// 两处入口不能各兑一半。
#[tauri::command]
pub fn quick_reveal(app: AppHandle, source: QuickSource, id: String, env: Option<String>) -> Result<ActionReply> {
    let core = crate::state::core();
    let user = core.check_session()?;
    rbac::require(&core.db, &user, perm::MENU_QUICK_LAUNCHER)?;
    let (payload, message) = match source {
        QuickSource::Note => {
            rbac::require(&core.db, &user, perm::NOTES_READ)?;
            let title = crate::notes::store::title(&core.db, &user, &id)?;
            (note_nav_payload(&id), format!("已在主窗口的笔记页打开「{title}」"))
        }
        QuickSource::Tool => {
            rbac::require(&core.db, &user, perm::HTML_PAGE_READ)?;
            let title = crate::html_pages::store::title(&core.db, &id)?;
            (tool_nav_payload(&id), format!("已在主窗口的工具页选中「{title}」"))
        }
        QuickSource::Quiz => {
            rbac::require(&core.db, &user, perm::QUIZ_LIBRARY_READ)?;
            let (library_id, seq) = crate::quiz::store::question_location(&core.db, &id)?
                .ok_or(AppError::NotFound)?;
            (quiz_nav_payload(&library_id, &id, seq), "已在主窗口的题库里翻到那道题".to_string())
        }
        QuickSource::Task => {
            rbac::require(&core.db, &user, perm::TASK_RELEASE_VIEW)?;
            let env_raw = env.as_deref().ok_or(AppError::InvalidInput)?;
            let env_v = crate::tasks::Env::parse(env_raw).ok_or(AppError::InvalidInput)?;
            let def = crate::tasks::task_def(&id).ok_or(AppError::InvalidInput)?;
            // 环境还得真是这一枚任务定义支持的档位：给一个不存在的 env 切过去，
            // 落点页会显示一个切不过去的开关——那就是"界面上有、点下去没反应"。
            if !def.envs.contains(&env_v) {
                return Err(AppError::InvalidInput);
            }
            // 提示里只报任务名，不报环境中文名：那两个字（测试/生产）活在前端 `ENVS` 里，
            // Rust 复述一份迟早会跟它漂移；环境本身在落点页的那个开关上看得到。
            (task_nav_payload(&id, env_v.as_str()), format!("已在主窗口的任务中心打开「{}」", def.label))
        }
        QuickSource::Account => {
            return Err(AppError::InvalidInput);
        }
    };
    audit(&core, Some(&user), &format!("quick_launcher.reveal.{}", source_key(source)), None, Some(&id), true, None, "launcher");
    reveal_in_main(&app, payload)?;
    Ok(ActionReply::ok("reveal", &message))
}

/// 审计里那一列的动作名。用后端已有的 `perm` 命名口径，不在前端另起一套。
fn source_key(source: QuickSource) -> &'static str {
    match source {
        QuickSource::Account => "account",
        QuickSource::Note => "note",
        QuickSource::Quiz => "quiz",
        QuickSource::Tool => "tool",
        QuickSource::Task => "task",
    }
}


#[tauri::command]
pub fn quick_action(app: AppHandle, action: QuickAction, item_id: String, target_id: String, credential_id: Option<String>) -> Result<ActionReply> {
    let core = crate::state::core();
    let user = core.check_session()?;
    // 审查 F9：索引改成写后置脏、读前重建。搜索是这条链上唯一的读侧，
    // 所以"刚改完别名立刻搜不到"这种事不会发生。
    core.ensure_index_fresh()?;
    rbac::require(&core.db, &user, perm::MENU_QUICK_LAUNCHER)?;
    let reply = match action {
        QuickAction::OpenTarget => open_target( target_id),
        QuickAction::OpenAndFill => open_and_fill( target_id, credential_id),
        QuickAction::CopyUsername => copy_item(item_id, QuickAction::CopyUsername),
        QuickAction::CopyPassword => copy_item(item_id, QuickAction::CopyPassword),
        QuickAction::ViewDetail => {
            // 权限仍走 target_detail 那条路判（不新增特权通道），但这里要的不是它的数据，
            // 而是"这一条你有权看"这个结论。真正要发生的是把主窗带到前台、落到账号中心、
            // 把这一条筛出来：旧写法只把返回值丢掉再回一句"详情已加载"，屏幕上什么都没有
            // （交付方 2026-10-20 两轮反馈：先"没调到应用"，再指定"跳转到这个页面搜索出当前搜索的信息"）。
            let detail = crate::commands::accounts::target_detail( target_id.clone())?;
            let alias = doc_of(&core, &item_id).map(|d| d.account_alias).unwrap_or_default();
            let keyword = if alias.is_empty() { detail.target.display_name.clone() } else { alias };
            audit(&core, Some(&user), "quick_launcher.view_detail", Some("target"), Some(&target_id), true, None, "launcher");
            reveal_in_main(&app, account_nav_payload(&target_id, &item_id, &keyword))?;
            Ok(ActionReply::ok("view_detail", &format!("已在主窗口的账号中心筛出「{}」", keyword)))
        }
        QuickAction::SelectOtherAccount => {
            let doc = doc_of(&core, &item_id).ok_or(AppError::NotFound)?;
            let vk = core.vault.current_vk().ok_or(AppError::Locked)?;
            let list = ql::candidates_for(&core.db, &vk, &user, &doc)?;
            let mut reply = ActionReply::ok("select_other_account", "请选择要使用的账号");
            reply.candidates = Some(list);
            Ok(reply)
        }
        QuickAction::SetDefault => {
            rbac::require(&core.db, &user, perm::ACC_SET_DEFAULT)?;
            repo::set_default_credential(&core.db, &user, &target_id, &item_id)?;
            audit(&core, Some(&user), "accounts.default.set", Some("item"), Some(&item_id), true, None, "launcher");
            core.rebuild_index()?;
            Ok(ActionReply::ok("set_default", "已设为该目标下你的默认账号"))
        }
    }?;

    // 收尾：浮层收不收、主窗要不要带上来，全由回执本身决定（判据见 follow_up）。
    // 这一步就是交付方报的那件事——"浏览器打开了，可浮层还压在它上面"。
    match follow_up(&reply) {
        FollowUp::Keep => {}
        FollowUp::Hide => {
            crate::launcher::show_or_hide(&app, false)?;
        }
        FollowUp::HideAndRaiseMain => {
            crate::launcher::show_or_hide(&app, false)?;
            focus_main(&app)?;
            emit_action_note(&app, &reply);
        }
    }
    Ok(reply)
}

fn copy_item(item_id: String, action: QuickAction) -> Result<ActionReply> {
    if action == QuickAction::CopyUsername {
        super::accounts::copy_username( item_id).map(|mut r| {
            r.action = "copy_username".into();
            r
        })
    } else {
        super::accounts::copy_password( item_id).map(|mut r| {
            r.action = "copy_password".into();
            r
        })
    }
}

/// 打开目标：只打开台账中保存的地址，且校验协议；绝不把凭据拼进 URL 或命令行。
#[tauri::command]
pub fn open_target(target_id: String) -> Result<ActionReply> {
    let core = crate::state::core();
    let user = core.check_session()?;
    rbac::require(&core.db, &user, perm::ACC_READ)?;
    let (url, target_type, protocol) = core.vault.with_vk(|vk| {
        let m = repo::target_meta(vk, &core.db, &target_id)?;
        let t = repo::get_target_row(&core.db, &target_id)?;
        // 只有 protocol/host 里真有一个值时才拼回去。两者都空却仍然拼，会得到一个非空的 "://"，
        // 下面那句 `url.is_empty()` 就白判了——「应用」类恰恰是空 host、空 protocol，最容易撞这一条。
        let url = if !m.url.is_empty() {
            m.url.clone()
        } else if m.protocol.is_empty() && m.host.is_empty() {
            String::new()
        } else {
            format!("{}://{}", m.protocol, m.host)
        };
        Ok::<_, AppError>((url, t.target_type, m.protocol))
    })?;
    if url.is_empty() {
        return Err(AppError::InvalidInput);
    }
    if repo::is_insecure_protocol(&target_type, &protocol) && !settings::get_bool(&core.db, "allow_insecure_protocols", false) {
        return Err(AppError::InsecureProtocolDisabled);
    }
    // 数据库类台账存的是 `jdbc:mysql://…` 这类地址。它不属于"浏览器能打开的 scheme"，
    // 但也不该被一律判无效输入——按引擎交给配置好的数据库客户端，没配置才交系统默认。
    if target_type == "database" {
        return open_database_target(&core, &user, &target_id, &url, &protocol, "accounts.open_target", "target");
    }
    // 「应用」存的是本机路径，没有 https|ssh 这类 scheme，必须赶在下面的 scheme 白名单之前分流出去
    // （处理方式与上面 database 那条支路同源，否则会一律被判「参数不合法」）
    if target_type == "application" {
        return launch_app_path(&core, &user, &target_id, &url, "accounts.open_target", "target");
    }
    let scheme = url.split(':').next().unwrap_or("").to_lowercase();
    if !matches!(scheme.as_str(), "https" | "http" | "ssh" | "sftp" | "rdp" | "vnc") {
        return Err(AppError::InvalidInput);
    }
    if scheme == "http" && !settings::get_bool(&core.db, "allow_insecure_protocols", false) {
        return Err(AppError::InsecureProtocolDisabled);
    }
    let outcome = open_in_browser(&core, &url)?;
    audit(&core, Some(&user), "accounts.open_target", Some("target"), Some(&target_id), true, None, "launcher");
    Ok(ActionReply {
        opened: Some(quick_launcher::query::address_summary(&url)),
        ..ActionReply::ok("open_target", &format!("{}打开", outcome.tool_note("浏览器")))
    })
}

/// 数据库类地址的跳转：引擎档 → 系统默认 → 都不行才降级成复制。
///
/// 复制这一步不是锦上添花：多数数据库客户端**不看 argv 里的地址**，能不能自动建连取决于那个
/// 客户端。所以话只说到"已交给 X"，同时把不含密码的连接信息放进剪贴板，让手动粘贴有路可走
/// （与 `connect_target` 的终端降级同一口径）。
fn open_database_target(
    core: &AppCore,
    user: &str,
    ref_id: &str,
    url: &str,
    protocol: &str,
    action: &str,
    ref_kind: &str,
) -> Result<ActionReply> {
    let addr = external_tools::sanitize_address(url);
    let note = match external_tools::open(&core.db, Kind::Database, protocol, &addr) {
        Ok(outcome) => outcome.tool_note("数据库工具"),
        Err(_) => {
            super::accounts::write_clipboard(&addr)?;
            return Ok(ActionReply::ok(
                action,
                "系统未能打开该数据库地址：非秘密连接信息（不含密码）已复制到剪贴板，请在客户端里手动连接",
            ));
        }
    };
    super::accounts::write_clipboard(&addr)?;
    audit(&core, Some(user), action, Some(ref_kind), Some(ref_id), true, None, "launcher");
    Ok(ActionReply {
        opened: Some(quick_launcher::query::address_summary(&addr)),
        ..ActionReply::ok(action, &format!("{note}；非秘密连接信息（不含密码）已复制到剪贴板"))
    })
}

/// 「应用」类台账的启动：那一栏存的是**本机应用路径**，直接交给系统启动它。
///
/// 三条边界：
/// ① 路径只作为参数交给系统启动器，凭据一个字都不参与（沿用终端那条"密码不写入命令行"的口径）；
/// ② 回显与审计只给**文件名**，不给整条本机路径——同 `AppError::ExternalToolRejected`
///    那句「正文不含路径本身」，审计与界面都不该抄一整条本机路径；
/// ③ 拉起只在 Rust 侧发生：`capabilities/default.json` 不含 shell/fs/http，JS 拿不到这个能力。
fn launch_app_path(
    core: &AppCore,
    user: &str,
    ref_id: &str,
    path: &str,
    action: &str,
    ref_kind: &str,
) -> Result<ActionReply> {
    let path = path.trim();
    if path.is_empty() {
        return Err(AppError::AppPathMissing);
    }
    ::open::that(path).map_err(|e| AppError::internal("启动应用", &e))?;
    audit(&core, Some(user), action, Some(ref_kind), Some(ref_id), true, None, "launcher");
    // 只报文件名：整条路径进审计与界面都没有可读价值，反而把本机结构抄进了日志
    let shown = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "已登记的应用".to_string());
    Ok(ActionReply {
        opened: Some(shown),
        ..ActionReply::ok(action, "已按台账里的本机路径启动这个应用")
    })
}

/// 用配置好的浏览器打开；没配置或那个浏览器已失效时交系统默认（`external_tools::open` 里判定）。
fn open_in_browser(core: &AppCore, url: &str) -> Result<external_tools::Outcome> {
    external_tools::open(&core.db, Kind::Browser, "", url)
}

/// 打开并安全填充：
/// 1) 校验会话/权限；2) 解析本次使用的凭据（默认账号，或用户显式选择的其它账号）；
/// 3) 打开精确地址；4) 签发一次性短时票据（只在 Rust 内存与 Native Messaging 通道中流转）。
/// 扩展未就绪时明确降级，不假装已填充。
#[tauri::command]
pub fn open_and_fill(target_id: String, credential_id: Option<String>) -> Result<ActionReply> {
    let core = crate::state::core();
    let user = core.check_session()?;
    rbac::require(&core.db, &user, perm::ACC_AUTOFILL)?;
    let item_id = match ql::resolve_fill_credential(&core.db, &user, &target_id, credential_id.as_deref()) {
        Ok(id) => id,
        // 没有有效默认账号时先展示选择器，绝不随机挑选或填充错误账号
        Err(AppError::NoDefaultCredential) => {
            let vk = core.vault.current_vk().ok_or(AppError::Locked)?;
            let mut reply = ActionReply::fail("open_and_fill", &AppError::NoDefaultCredential);
            reply.candidates = Some(ql::candidates_for_target(&core.db, &vk, &user, &target_id)?);
            return Ok(reply);
        }
        Err(e) => return Err(e),
    };

    ql::authorize(&core.db, &core.vault, &user, QuickAction::OpenAndFill, &item_id)?;
    let url = core.vault.with_vk(|vk| {
        let m = repo::target_meta(vk, &core.db, &target_id)?;
        let p = repo::item_payload(vk, &core.db, &item_id)?;
        Ok::<_, AppError>(if p.login_url_override.is_empty() { m.url } else { p.login_url_override })
    })?;
    if url.is_empty() {
        return Err(AppError::InvalidInput);
    }

    if !extension_gate(&core) {
        // 明确降级：只打开网站，并提供单独的用户名/密码复制动作
        let outcome = open_in_browser(&core, &url)?;
        audit(&core, Some(&user), "accounts.fill.unavailable", Some("item"), Some(&item_id), false, Some("EXTENSION_UNAVAILABLE"), "launcher");
        return Ok(ActionReply {
            opened: Some(parser_origin_for_log(&url)),
            message: format!(
                "浏览器扩展未就绪：{}打开网站。请手动输入，或使用「复制用户名」「复制密码」两个单独动作。",
                outcome.tool_note("浏览器")
            ),
            ..ActionReply::fail("open_and_fill", &AppError::ExtensionUnavailable)
        });
    }

    let (ticket, binding) = ql::issue_fill_ticket(&core.db, &core.tickets, &core.vault, &user, &item_id)?;
    // 填充票绑的是**那一个浏览器**的 origin：用系统默认打开，很可能根本不是装了扩展的那一枚，
    // 所以这里同样要认「外部工具」页配的浏览器。
    let outcome = open_in_browser(&core, &url)?;
    repo::touch_last_accessed(&core.db, &item_id)?;
    audit(&core, Some(&user), "accounts.fill.request", Some("item"), Some(&item_id), true, None, "launcher");
    let expires_in = (ticket.expires_at - chrono::Utc::now().timestamp()).max(0);
    Ok(ActionReply {
        fill: Some(super::FillGrant { status: "awaiting".into(), origin: parser_origin(&binding.origin), expires_in_seconds: expires_in }),
        opened: Some(parser_origin(&binding.origin)),
        ..ActionReply::ok("open_and_fill", &format!("{}打开网站，等待浏览器扩展凭票据填充", outcome.tool_note("浏览器")))
    })
}

fn parser_origin(url: &str) -> String {
    quick_launcher::query::address_summary(url)
}

fn parser_origin_for_log(url: &str) -> String {
    quick_launcher::query::address_summary(url)
}

/// 非 web 类凭据的一键连接入口：终端交终端档、数据库交引擎档。
/// 绝不把口令或私钥口令放进命令行参数、Shell 历史或日志。
///
/// 名字从 `connect_terminal` 改过来：这一条一直同时服务 terminal、database 与导入来的其它类型，
/// 叫"终端"会让下一位读者以为数据库类不该走这里（账号中心的分流注释立的正是
/// "文案得跟命令真正做的事一致"）。
#[tauri::command]
pub fn connect_target(item_id: String) -> Result<ActionReply> {
    let core = crate::state::core();
    let user = core.check_session()?;
    ql::authorize(&core.db, &core.vault, &user, QuickAction::OpenTarget, &item_id)?;
    let row = repo::get_item_row(&core.db, &user, &item_id)?;
    let (host, port, protocol, username, url, database_name) = core.vault.with_vk(|vk| {
        let m = repo::target_meta(vk, &core.db, &row.target_id)?;
        let p = repo::item_payload(vk, &core.db, &item_id)?;
        Ok::<_, AppError>((m.host, m.port, m.protocol, p.username, m.url, m.database_name))
    })?;
    // 「应用」那一栏填的是本机路径，不是主机名——地址派生刻意不给它 host/protocol
    // （见 lib/targetAddress.ts 的 application 分支），所以必填字段是 url。
    // 这条分流必须排在下面的 host 空值闸**之前**，否则应用档一点「打开应用」就报「参数不合法」。
    if row.item_type == "application" {
        return launch_app_path(&core, &user, &item_id, &url, "accounts.connect", "item");
    }
    if host.is_empty() {
        return Err(AppError::InvalidInput);
    }
    let allow_weak = settings::get_bool(&core.db, "allow_insecure_protocols", false);
    if repo::is_insecure_protocol(&row.item_type, &protocol) && !allow_weak {
        return Err(AppError::InsecureProtocolDisabled);
    }
    let authority = if port.is_empty() { host.clone() } else { format!("{host}:{port}") };
    match row.item_type.as_str() {
        "terminal" => {
            let p = if protocol.is_empty() { "ssh".to_string() } else { protocol.clone() };
            if p == "ssh" {
                let url = format!("ssh://{username}@{authority}");
                match external_tools::open(&core.db, Kind::Terminal, "", &url) {
                    Ok(outcome) => {
                        audit(&core, Some(&user), "accounts.connect", Some("item"), Some(&item_id), true, None, "launcher");
                        Ok(ActionReply {
                            opened: Some(format!("ssh://{host}")),
                            ..ActionReply::ok("open_target", &format!("{}打开 SSH 连接入口；密码需在终端中由你本人输入，应用不会写入命令行", outcome.tool_note("终端工具")))
                        })
                    }
                    Err(_) => {
                        let info = format!("{p}://{username}@{authority}");
                        super::accounts::write_clipboard(&info)?;
                        Ok(ActionReply { opened: None, ..ActionReply::ok("open_target", "系统未能直接打开终端：已复制非秘密连接信息（不含密码），请在终端中粘贴并手动完成认证") })
                    }
                }
            } else {
                let info = format!("{p}://{authority}");
                super::accounts::write_clipboard(&info)?;
                Ok(ActionReply::ok("open_target", &format!("{p} 需由系统客户端完成：已复制主机信息（不含密码）")))
            }
        }
        "database" => {
            // 台账里存过原文地址就优先用它（`jdbc:oracle:thin:@//…` 这类形状派生不出来）；
            // 只有分栏的导入记录才按 protocol/host/port/库名 拼回去。
            let addr = if url.trim().is_empty() {
                let tail = if database_name.trim().is_empty() { String::new() } else { format!("/{database_name}") };
                format!("{}://{authority}{tail}", if protocol.is_empty() { "jdbc" } else { protocol.as_str() })
            } else {
                url.clone()
            };
            open_database_target(&core, &user, &item_id, &addr, &protocol, "open_target", "item")
        }
        other => {
            let info = format!("{username}@{authority}");
            super::accounts::write_clipboard(&info)?;
            Ok(ActionReply::ok("open_target", &format!("{other}：已复制非秘密连接信息（不含密码），请使用本机已安装的客户端连接")))
        }
    }
}

/// 快捷键：查看 / 修改 / 恢复默认。注册失败时保留旧值并明确提示。
#[tauri::command]
pub fn launcher_preferences() -> Result<serde_json::Value> {
    let core = crate::state::core();
    let current = core.shortcut.lock().clone();
    Ok(serde_json::json!({
        "shortcut": current,
        "default": shortcut::default_accelerator(),
        "enabled": settings::get_bool(&core.db, "quick_launcher_enabled", true),
        "showRecentWhenEmpty": settings::get_bool(&core.db, "quick_launcher_show_recent", true),
        "rankRecentFavorite": settings::get_bool(&core.db, "quick_launcher_rank_recent_favorite", true),
        "resultLimit": settings::get_i64(&core.db, "quick_launcher_result_limit", 20),
        "syntax": parser::syntax_help(),
    }))
}

#[tauri::command]
pub fn set_launcher_shortcut(app: tauri::AppHandle, accelerator: String) -> Result<serde_json::Value> {
    let core = crate::state::core();
    let user = core.check_session()?;
    rbac::require(&core.db, &user, perm::SYS_SECURITY)?;
    let old = core.shortcut.lock().clone();
    shortcut::validate_accelerator(&accelerator).map_err(|_| AppError::InvalidInput)?;
    crate::launcher::rebind(&app, &core, &accelerator, &old)
}

#[tauri::command]
pub fn set_launcher_enabled(app: tauri::AppHandle, enabled: bool) -> Result<serde_json::Value> {
    let core = crate::state::core();
    let user = core.check_session()?;
    rbac::require(&core.db, &user, perm::SYS_SECURITY)?;
    settings::set(&core.db, "quick_launcher_enabled", if enabled { "true" } else { "false" }, "install")?;
    crate::launcher::apply_enabled(&app, &core, enabled)
}

#[tauri::command]
pub fn launcher_visibility(app: tauri::AppHandle, visible: bool) -> Result<()> {
    let core = crate::state::core();
    if visible && core.vault.is_unlocked() {
        // 只有解锁后才可以显示结果；锁定时窗口内只呈现解锁面板
        core.rebuild_index()?;
    }
    crate::launcher::show_or_hide(&app, visible)
}

/// —— 以下两个函数只由本机 IPC（Native Messaging 宿主进程）调用，不注册为 webview 命令 ——

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantChallenge {
    pub ticket_id: String,
    pub ticket_secret: String,
    pub target_id: String,
    pub credential_id: String,
    pub origin: String,
    pub expires_at: i64,
    /// 需要用户在桌面端确认（该凭据配置了「每次填充前确认」）
    pub confirm_required: bool,
}

/// 第一步：扩展报告当前页面 Origin，宿主向桌面端索取一次性挑战。
/// 只有存在与 Origin + 当前会话严格绑定的未过期票据时才返回。
pub fn challenge_for_origin(core: &AppCore, origin: &str) -> Option<GrantChallenge> {
    let session_id = core.vault.session_id()?;
    let (id, secret, binding) = core.tickets.grant_for_origin(origin, &session_id)?;
    let confirm_required = core
        .vault
        .with_vk(|vk| repo::item_payload(vk, &core.db, &binding.credential_id).map(|p| p.confirm_before_fill))
        .unwrap_or(true);
    let expires_at = core.tickets.expires_at(&id)?;
    Some(GrantChallenge {
        ticket_id: id,
        ticket_secret: secret.to_string(),
        target_id: binding.target_id,
        credential_id: binding.credential_id,
        origin: binding.origin,
        expires_at,
        confirm_required,
    })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillRequest {
    pub ticket_id: String,
    pub ticket_secret: String,
    pub target_id: String,
    pub credential_id: String,
    pub origin: String,
}

/// 第二步：宿主出示票据，桌面端一次性消费并返回凭据。
/// 任何绑定不符/过期/重放都会失败；成功后凭据只经 stdout 长度前缀帧交给宿主。
pub fn complete_fill(core: &AppCore, req: &FillRequest) -> Option<(String, String)> {
    let session_id = core.vault.session_id()?;
    let binding = crate::crypto::tokens::TicketBinding {
        target_id: req.target_id.clone(),
        credential_id: req.credential_id.clone(),
        origin: req.origin.clone(),
        app_user_id: core.vault.active_user()?,
        session_id,
    };
    core.tickets.redeem(&req.ticket_id, &req.ticket_secret, &binding).ok()?;
    let (username, password) = core
        .vault
        .with_vk(|vk| {
            let p = repo::item_payload(vk, &core.db, &req.credential_id)?;
            Ok::<_, AppError>((p.username.clone(), p.password.expose().to_string()))
        })
        .ok()?;
    let _ = repo::touch_last_accessed(&core.db, &req.credential_id);
    let _ = crate::audit::record(
        &core.db,
        core.vault.active_user().as_deref(),
        "accounts.fill.success",
        Some("item"),
        Some(&req.credential_id),
        "success",
        None,
        Some("extension"),
    );
    Some((username, password))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 载荷形状是跨窗契约的一半（另一半在 `src/state/launcherNav.ts`，由 ipcContract.test.ts 比字面量）。
    /// `keyword` 是这一条凭据的别名：主窗右栏的关键字匹配的就是 `accountAlias` 与脱敏用户名，
    /// 把浮层里那次搜索的原串直接搬过去是错的——原串可能命中的是系统名或地址，搬过去会筛成空表。
    ///
    /// `page` 是四页共用的判别键（账号/笔记/题库/工具/任务中心都从这一个事件落）：
    /// 少了它，主窗只会无条件切到账号中心，笔记那一类点进去就是一片空白。
    #[test]
    fn account_nav_payload_uses_camel_case_keys_and_names_the_page() {
        let p = account_nav_payload("t-9", "i-3", "日常办公");
        assert_eq!(p["page"], "accounts");
        assert_eq!(p["targetId"], "t-9");
        assert_eq!(p["itemId"], "i-3");
        assert_eq!(p["keyword"], "日常办公");
    }

    /// 另外三页的载荷各自只带落点需要的坐标，不带关键字：
    /// 它们按 id 选中，页内筛选框保持原样才是可预期的行为。
    #[test]
    fn other_pages_carry_only_their_own_coordinates() {
        assert_eq!(note_nav_payload("n-1")["page"], "notes");
        assert_eq!(note_nav_payload("n-1")["noteId"], "n-1");
        assert_eq!(tool_nav_payload("p-1")["page"], "html");
        assert_eq!(tool_nav_payload("p-1")["pageId"], "p-1");

        let q = quiz_nav_payload("l-1", "q-9", 42);
        assert_eq!(q["page"], "quiz");
        assert_eq!(q["libraryId"], "l-1");
        assert_eq!(q["seq"], serde_json::json!(42));

        let t = task_nav_payload("release", "prod");
        assert_eq!(t["page"], "tasks");
        assert_eq!(t["taskKey"], "release");
        assert_eq!(t["env"], "prod");
    }

    /// 收尾判据（交付方 2026-11-20：点了能力之后浮层必须自己收起来）。
    /// 这三条规则是整个改动里唯一有"取舍"的地方，所以逐支钉死，不靠人工回归去记。
    #[test]
    fn follow_up_closes_the_overlay_except_when_user_must_pick_next() {
        // ① 候选态：用户要在浮层里接着选，留着
        let mut picking = ActionReply::ok("select_other_account", "请选择要使用的账号");
        picking.candidates = Some(vec![]);
        assert!(matches!(follow_up(&picking), FollowUp::Keep));

        // ② 成功且把人带走了（网站/终端/数据库工具）：只收浮层，不抢主窗
        let opened = ActionReply {
            opened: Some("https://oa.example.cn".into()),
            ..ActionReply::ok("open_and_fill", "浏览器打开网站，等待浏览器扩展凭票据填充")
        };
        assert!(matches!(follow_up(&opened), FollowUp::Hide));
        let opened_target = ActionReply {
            opened: Some("https://oa.example.cn".into()),
            ..ActionReply::ok("open_target", "浏览器已打开")
        };
        assert!(matches!(follow_up(&opened_target), FollowUp::Hide));
    }

    /// 哪儿也没去的动作，以及**失败/降级**：收浮层的同时必须把主窗带上来，
    /// 否则提示只剩一个已经消失的浮层可说——那又回到"点了没反应"。
    #[test]
    fn follow_up_raises_main_when_the_reply_would_otherwise_be_invisible() {
        for action in ["copy_username", "copy_password", "set_default"] {
            let r = ActionReply::ok(action, "已完成");
            assert!(matches!(follow_up(&r), FollowUp::HideAndRaiseMain), "{action} 该把主窗带上来");
        }
        // 扩展未就绪：ok=false 但浏览器其实已经打开——这一支必须仍看得见那句话
        let mut degraded = ActionReply {
            opened: Some("https://oa.example.cn".into()),
            ..ActionReply::fail("open_and_fill", &AppError::ExtensionUnavailable)
        };
        degraded.message = "浏览器扩展未就绪：请手动输入，或使用「复制用户名」「复制密码」两个单独动作。".into();
        assert!(matches!(follow_up(&degraded), FollowUp::HideAndRaiseMain));
        // 而无默认账号那一条是候选态（ok=false 但 candidates 有值）：留在浮层里选
        let mut no_default = ActionReply::fail("open_and_fill", &AppError::NoDefaultCredential);
        no_default.candidates = Some(vec![]);
        assert!(matches!(follow_up(&no_default), FollowUp::Keep));
    }
}
