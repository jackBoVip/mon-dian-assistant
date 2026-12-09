/**
 * 与 Rust 后端命令一一对应的类型（唯一事实来源：src-tauri/ 下的 Serialize/Deserialize 结构）。
 * 术语严格区分：
 *  - AppUser  = 本软件使用者（解锁保险库的人）
 *  - VaultTarget / VaultItem = 外部系统的目标地址 / 该目标下的一条外部系统账号凭据
 *  - 主密码 = 本软件使用者的解锁密码，绝不出现在台账类型里
 * 前端类型中永不出现秘密明文字段的默认值；明文只在显式 reveal_secret 后按后端返回的 visibleSeconds 短暂存在。
 */

import type { PageKey } from './pageMeta'

// —— 目标类型（与 repo::ALL_TYPES 对齐；后端字段是 String，未知值必须可呈现） ——
export const KNOWN_TARGET_TYPES = [
  'web',
  'terminal',
  'database',
  'network_device',
  'cloud_service',
  'file_transfer',
  'application',
  'generic_secret',
] as const

export type KnownTargetType = (typeof KNOWN_TARGET_TYPES)[number]

/** 后端 target_type/item_type 为自由字符串；界面按已知类型上色，未知类型回退展示原文，绝不丢弃行。 */
export type TargetType = KnownTargetType | (string & {})

export const TARGET_TYPE_LABELS: Record<KnownTargetType, string> = {
  web: '网页',
  terminal: '终端',
  database: '数据库',
  network_device: '网络设备',
  cloud_service: '云平台',
  file_transfer: '文件传输',
  // 这两档从出厂 CHECK 起就在库里（migrations/0001_init.sql:99-101），此前只是没放进新建下拉。
  // 2026-12-08 交付方点名改叫「应用」「其他」，所以历史上导入过的同类型行也一起改口——
  // 同一份字典不该在两处有两个名字。
  application: '应用',
  generic_secret: '其他',
}

export function targetTypeLabel(t: string): string {
  return TARGET_TYPE_LABELS[t as KnownTargetType] ?? t
}

export const TYPE_FILTERS: Array<{ key: 'all' | KnownTargetType; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'web', label: '网页' },
  { key: 'terminal', label: '终端' },
  { key: 'database', label: '数据库' },
  { key: 'network_device', label: '网络设备' },
  { key: 'cloud_service', label: '云平台' },
  { key: 'file_transfer', label: '文件传输' },
  { key: 'application', label: '应用' },
  { key: 'generic_secret', label: '其他' },
]

// —— 主题（内置四套与 Rust settings::THEME_STYLES 字面量完全一致；S 轮起只有原型那四套） ——
// 明暗身份由主题本身携带，不再有 AppearanceMode 轴，也没有玻璃强度滑杆。
// 0012 起还有一类**自定义档**：`custom-<id>`，令牌表存在 custom_themes 里、运行时注入成
// [data-theme="custom-<id>"] 一条规则。它们不在这份标签表里（那是编译期的四套），名字随用户起。
export type BuiltinThemeStyle = 'glass' | 'minimal' | 'obsidian' | 'cyber'
export type ThemeStyle = BuiltinThemeStyle | `custom-${string}`

export const CUSTOM_THEME_PREFIX = 'custom-'

export const BUILTIN_THEME_LABELS: Record<BuiltinThemeStyle, string> = {
  glass: '极光液态',
  minimal: '极简纯白',
  obsidian: '曜石暗夜',
  cyber: '赛博霓虹',
}

export function isBuiltinThemeStyle(v: string): v is BuiltinThemeStyle {
  return v in BUILTIN_THEME_LABELS
}

/** 后端返回的一档主题：id 是表主键（不含 custom- 前缀），tokens 是已校验的 JSON 对象串。 */
export interface CustomTheme {
  id: string
  name: string
  tokens: string
}

export function customThemeStyle(id: string): ThemeStyle {
  return `${CUSTOM_THEME_PREFIX}${id}` as ThemeStyle
}

export function customThemeId(style: string): string | null {
  return style.startsWith(CUSTOM_THEME_PREFIX) ? style.slice(CUSTOM_THEME_PREFIX.length) : null
}

// —— 错误形状（AppError 序列化：code/message/detail；前端本地错误可能不带 detail） ——
export interface AppErrorShape {
  code: string
  message: string
  detail?: string
}

// —— vault 命令 ——

/** commands::mod::AppStatus（vault_status / vault_initialize / vault_unlock / change_master_password 返回） */
export interface AppStatus {
  initialized: boolean
  unlocked: boolean
  userCount: number
  appUserId: string | null
  nickname: string | null
  schemaVersion: number
  appVersion: string
  platform: string
  arch: string
}

/** commands::mod::LockoutInfo */
export interface LockoutInfo {
  locked: boolean
  failedCount: number
  secondsRemaining: number
  attemptsRemaining: number
}

/** commands::mod::LoginProfileUser（登录选择器用的精简信息） */
export interface LoginProfileUser {
  id: string
  nickname: string
  internalCode: string
}

/** commands::mod::LoginProfile（login_profile 返回；注意 users 是精简的 LoginProfileUser，不是 AppUserSummary）
 * L 轮起不再有 passwordPolicy 字段：主密码没有任何强度要求，解锁页那条"策略提示"显示的是不会生效的值。 */
export interface LoginProfile {
  initialized: boolean
  singleUser: boolean
  users: LoginProfileUser[]
  /** 只针对被选中/首个使用者展示锁定状态 */
  lockout: LockoutInfo | null
}

/** commands::mod::PasswordAssessmentView（password_strength 返回） */
export interface PasswordAssessment {
  acceptable: boolean
  score: number
  lengthOk: boolean
  hasClassVariation: boolean
  notCommon: boolean
  hint: string
}

/** auth::users::AppUserSummary（list_app_users / create_app_user 返回） */
export interface AppUserSummary {
  id: string
  nickname: string
  status: string
  roles: string[]
  lastLoginAt: string | null
  createdAt: string
  /** 内部标识仅供系统管理页展示，任何登录/解锁流程都不要求用户输入它 */
  generatedAccountCode: string
}

/** commands::vault::RoleSummary（list_roles 返回） */
export interface RoleSummary {
  code: string
  name: string
  description: string
  builtin: boolean
  /** active / disabled；停用角色不授予任何权限 */
  status: string
}

/** commands::rbac::RoleAdminSummary（list_roles_admin 返回） */
export interface RoleAdminSummary {
  id: string
  code: string
  name: string
  description: string
  status: string
  builtin: boolean
  userCount: number
  /** 菜单键与操作键混排，均按 permission_key 升序 */
  permissions: string[]
}

/** commands::rbac::PermissionRow（list_permissions 返回） */
export interface PermissionRow {
  key: string
  name: string
  type: 'menu' | 'action'
  description: string | null
}

/** commands::vault::keystore_diagnostics 返回（serde_json 动态对象）
 *  本包默认把数据库主密钥放在本机 0600 文件，不再探测系统安全存储（探针＝授权框）。 */
export interface KeystoreDiagnostics {
  /** 'local-file-0600' | 'unknown'：数据库主密钥的实际存放位置 */
  dbKeyStore: string
  /** 旧存放位置名称（macOS Keychain 等）。纯字符串，界面只用它说明那份旧库的密钥原本放在哪 */
  legacyBackend: string
  /** 文件密钥的同意来源（见 DeviceKeyConsentStatus.consent）；读不到标记时为 none */
  deviceKeyConsent: DeviceKeyConsentStatus['consent']
  note: string
}

/** commands::devicekey::device_key_consent_status 返回（serde_json 动态对象） */
export interface DeviceKeyConsentStatus {
  /** true：本机还没有密钥文件，必须先获得操作者显式同意才会写入任何字节 */
  needed: boolean
  /** none=尚未写入 / consented=本次由操作者显式同意后写入 / legacy-file=加设同意闸门前的旧版本遗留文件 */
  consent: 'none' | 'consented' | 'legacy-file'
  /** fresh=全新安装（同意后新生成一把）/ legacy-vault=库已在但密钥在旧存放位置，同意后原样迁移 */
  reason: 'fresh' | 'legacy-vault'
  legacyBackend: string
  keyFile: string
}

/** commands::boot::boot_failure_status 返回（serde_json 固定键集，未失败时其余字段为空串） */
export interface BootFailureStatus {
  /** true：启动装配失败，界面只能渲染失败页，不得再发任何读库命令 */
  failed: boolean
  /** 失败阶段：data-dir=数据目录不可用 / device-key=取用数据库密钥失败 / assembly=建库与迁移失败 */
  stage: '' | 'data-dir' | 'device-key' | 'assembly'
  /** 后端稳定错误码（error.rs AppError::code()） */
  code: string
  /** 后端那句面向用户的中文说明（AppError 的 Display） */
  message: string
  /** 失败涉及的数据目录；目录本身不可用时为空串 */
  dataDir: string
}

/** commands::menus::MenuNode（list_menu_nodes 返回全部节点，含停用项） */
export interface MenuNode {
  id: string
  nodeKey: string
  parentId: string | null
  label: string
  pageKey: PageKey | null
  kind: 'group' | 'page'
  builtin: boolean
  status: 'active' | 'disabled'
  sortOrder: number
  /** 这个入口的菜单权限键（三枚旧键沿用，其余为 menu.node.<nodeKey>） */
  permKey: string
}

// —— 外部工具档（commands/external_tools.rs）——

/** 三档工具：浏览器与终端是固定两档，数据库按引擎可增删。 */
export type ToolKind = 'browser' | 'terminal' | 'database'

/** external_tools::ToolView（list_external_tools 返回；appPath 为空即未配置=交系统默认） */
export interface ExternalTool {
  id: string
  kind: ToolKind
  /** 仅数据库档非空，且已由后端归一化成小写引擎标识 */
  engine: string
  label: string
  appPath: string
  /** 由后端现查本机文件系统：配置过的应用在本机还在不在 */
  pathExists: boolean
}

// —— 窗口形态（commands/system.rs::window_chrome）——

/**
 * window_chrome::Chrome。`titleBarStyle`/`hiddenTitle` 是 macOS 专属配置，
 * 所以 Windows/Linux 的框是后端在 setup 里运行时去掉的 —— 去框之后系统不再提供
 * 窗口按钮，这三颗必须由界面画，而"该不该画"只有后端知道，故走这一枚查询。
 */
export interface WindowChrome {
  customControls: boolean
  /** std::env::consts::OS：'macos' | 'windows' | 'linux' */
  platform: string
}

// —— accounts 命令 ——

/** db::repo::TargetRow（list_targets / create_target / update_target / find_similar_targets 返回） */
export interface TargetRow {
  id: string
  targetType: TargetType
  displayName: string
  groupId: string | null
  status: string
  createdAt: string
  updatedAt: string
  credentialCount: number
}

/** commands::accounts::list_targets_paged 返回。total 是**符合筛选条件的总数**，不是本页条数。 */
export interface PagedTargets {
  rows: TargetRow[]
  total: number
  page: number
  pageSize: number
}

/** db::repo::ItemRow（target_detail 里嵌的 items；列表视图请用 ItemView） */
export interface ItemRow {
  id: string
  targetId: string
  accountAlias: string
  itemType: TargetType
  status: string
  favorite: boolean
  tags: string[]
  createdAt: string
  updatedAt: string
  version: number
  /** 当前使用者的默认账号标记（per-user preference） */
  isDefaultForCurrentUser: boolean
}

/** commands::accounts::ItemView = ItemRow 展平 + 脱敏/可用性标志（target_items / create_item / update_item 返回） */
export interface ItemView extends ItemRow {
  usernameMasked: string
  hasPassword: boolean
  hasToken: boolean
  hasPrivateKey: boolean
  canReveal: boolean
}

/**
 * commands::accounts::ItemDetail（item_detail 返回；ItemView 用 #[serde(flatten)] 展平，所以 JSON 仍是扁平对象）。
 * 这是编辑对话框的比较基准：只返回非秘密的可编辑字段，秘密（密码/令牌/私钥/口令短语）任何命令都不回显。
 * username 只在后端判定当前使用者可查看秘密时给出原文，否则为 null——此时前端不得假装知道原文，
 * 也不得因为"读不到"就把空串当成用户的清空意图。
 * canUpdate 为 false 表示当前使用者不能写这条凭据，界面不应提供保存动作。
 */
export interface ItemDetail extends ItemView {
  username: string | null
  note: string
  authMethod: string
  browserHint: string
  loginUrlOverride: string
  confirmBeforeFill: boolean
  canUpdate: boolean
}

/**
 * db::repo::DeletedItemRow（list_deleted_items 的元素）。
 * 回收站条目只有凭据行 + 所属系统名 + 删除时间：既没有秘密，也没有用户名原文
 * （ItemRow 本身不含 username），界面不得为这两类字段编造列。
 * 与 restore_item 一样要求 accounts.delete 权限，无权限时后端回 FORBIDDEN。
 */
export interface DeletedItemRow {
  item: ItemRow
  targetName: string
  deletedAt: string
}

/** db::repo::GroupRow（list_groups 返回；create_group 只返回新 id 字符串） */
export interface GroupRow {
  id: string
  name: string
  parentId: string | null
  targetCount: number
}

/**
 * commands::mod::TargetMetaView（target_detail.meta）。
 * 键是 camelCase，因为出线上换了一层带 `rename_all = "camelCase"` 的响应视图；
 * 存储用的 `db::repo::TargetSecretPayload` 本身是 snake_case（它的 JSON 键同时是加密落库格式，
 * 不能改名），而 serde 外层结构体的 rename_all **不传导到嵌套结构体** —— 以前这里写着
 * "serde 无 rename，字段本就 camelCase"，那句是错的，测试 mock 照着写错、真机却在渲染期抛错白屏。
 * 键名契约由 Rust 侧 `target_detail_meta_went_out_with_the_keys_the_frontend_declares` 钉住。
 */
export interface TargetMeta {
  url: string
  allowedOrigin: string
  host: string
  port: string
  databaseName: string
  tenant: string
  vendor: string
  protocol: string
  extra: Record<string, string>
}

/** commands::mod::TargetDetail（target_detail 返回） */
export interface TargetDetail {
  target: TargetRow
  meta: TargetMeta
  items: ItemRow[]
  insecureProtocol: boolean
  fillAvailable: boolean
}

/** commands::mod::StatsView（vault_stats 返回；byType 是数组不是 Record） */
export interface VaultStats {
  targetCount: number
  credentialCount: number
  byType: Array<{ typeKey: string; count: number }>
  favoriteCount: number
}

/** commands::accounts::RevealedSecret（reveal_secret 返回；无 itemId/username 字段） */
export interface RevealedSecret {
  value: string
  visibleSeconds: number
}

/** SecretField 枚举线格式：snake_case（reveal_secret 的 field 参数） */
export type SecretField = 'password' | 'token' | 'private_key' | 'passphrase'

/**
 * commands::accounts::TargetFilter（list_targets 的 filter 参数）。
 * serde deny_unknown_fields：不得多发任何一个键；Option 字段可省略。
 */
export interface TargetFilter {
  itemType?: string | null
  groupId?: string | null
  favoriteOnly?: boolean | null
  keyword?: string | null
  /** 标签筛选（需求 §2.2）。空串/缺省 = 不过滤；后端按凭据标签命中并大小写不敏感。 */
  tag?: string | null
  /** 只看还没归组的系统（2026-12-07 补）。与 groupId 互斥，由界面上那一个控件保证。 */
  unassignedOnly?: boolean | null
}

/** commands::accounts::recent_access 返回。只有非秘密摘要：目标名、凭据别名、类型、访问时刻。 */
export interface RecentAccessRow {
  itemId: string
  targetId: string
  targetName: string
  itemType: string
  accountAlias: string
  lastAccessedAt: string
}

/**
 * commands::mod::CreateTargetInput（create_target / update_target 的 input 参数）。
 * deny_unknown_fields：字段与 Rust 结构完全一致（无 note 字段——备注属于凭据不属于目标）。
 */
export interface CreateTargetInput {
  displayName: string
  targetType: string
  url?: string
  allowedOrigin?: string
  host?: string
  port?: string
  databaseName?: string
  tenant?: string
  vendor?: string
  protocol?: string
  groupId?: string | null
}

/**
 * commands::mod::CreateItemInput（create_item 的 input 参数；update_item 请用 UpdateItemPatch）。
 * deny_unknown_fields：字段与 Rust 结构完全一致；#[serde(default)] 的字符串字段可省略。
 */
export interface CreateItemInput {
  targetId: string
  accountAlias: string
  username?: string
  password?: string
  token?: string
  privateKey?: string
  passphrase?: string
  note?: string
  authMethod?: string
  browserHint?: string
  loginUrlOverride?: string
  confirmBeforeFill?: boolean | null
  tags?: string[]
  setAsDefault?: boolean | null
}

/**
 * commands::mod::UpdateItemInput（update_item 的 input 参数）。
 * 缺省（undefined）= 保留原值；显式空串 = 清空该字段。
 * 秘密不回显，所以绝不能用 CreateItemInput 整包覆盖，否则只改别名也会清空密码。
 */
export interface UpdateItemPatch {
  accountAlias?: string
  username?: string
  password?: string
  token?: string
  privateKey?: string
  passphrase?: string
  note?: string
  authMethod?: string
  browserHint?: string
  loginUrlOverride?: string
  confirmBeforeFill?: boolean
  tags?: string[]
}

// —— launcher 命令 ——

/** QuickAction 枚举线格式：snake_case（quick_action 的 action 参数、AccountHit.actions） */
export type QuickAction =
  | 'open_target'
  | 'open_and_fill'
  | 'copy_username'
  | 'copy_password'
  | 'view_detail'
  | 'select_other_account'
  | 'set_default'

/** quick_launcher::query::QuickSource —— 这一行来自哪一类内容，也是 quick_reveal 的分派键 */
export type QuickSource = 'account' | 'note' | 'quiz' | 'tool' | 'task'

/** quick_launcher::search::MatchKind —— 完全匹配 > 前缀匹配 > 包含匹配 */
export type MatchKind = 'exact' | 'prefix' | 'contains'

/**
 * quick_launcher::query::AccountHit —— 保险库凭据。
 * 字段与扩展前那条 QuickResult 逐一对应，一个没减：quick_action 读的就是这些键。
 */
export interface AccountHit {
  source: 'account'
  targetId: string
  itemId: string
  systemName: string
  itemType: TargetType
  accountAlias: string
  /** 用户名按隐私策略脱敏后的展示值 */
  usernameMasked: string
  addressSummary: string
  tags: string[]
  isDefault: boolean
  favorite: boolean
  credentialCountOnTarget: number
  actions: QuickAction[]
  matchKind: MatchKind
}

/** quick_launcher::query::NoteHit —— 笔记：标题 + 摘要。命中正文时摘要锚在命中处。 */
export interface NoteHit {
  source: 'note'
  noteId: string
  title: string
  snippet: string
  updatedAt: string
  matchKind: MatchKind
}

/**
 * quick_launcher::query::QuizHit —— 题库里的一道题。
 * 落点坐标是 (libraryId, seq)：seq 是题在该库内的序号，题库页用它算出翻到第几页。
 * 后端刻意不下发答案与选项：浮层是置顶窗，答案不该跟着题干飘在桌面上。
 */
export interface QuizHit {
  source: 'quiz'
  questionId: string
  libraryId: string
  libraryName: string
  seq: number
  qtype: string
  stem: string
  matchKind: MatchKind
}

/** quick_launcher::query::ToolHit —— 工具页里的一份 HTML 页面（只有标题参与检索） */
export interface ToolHit {
  source: 'tool'
  pageId: string
  title: string
  updatedAt: string
  matchKind: MatchKind
}

/** quick_launcher::query::TaskHit —— 任务中心一枚任务定义的一档环境 */
export interface TaskHit {
  source: 'task'
  taskKey: string
  label: string
  env: TaskEnv
  matchKind: MatchKind
}

export type QuickHit = AccountHit | NoteHit | QuizHit | ToolHit | TaskHit

/** commands::mod::SearchReply（quick_search 返回；syntaxError 是纯字符串说明，无 code/message 结构） */
export interface SearchReply {
  locked: boolean
  results: QuickHit[]
  /** 解析失败时只回错误说明，绝不回显查询原文 */
  syntaxError?: string
  /**
   * 这次只搜了保险库：查询里带了字段限定（`系统:OA`）或逗号分隔的多条件。
   * 界面上要把它说出来，否则"输入 系统:OA 之后笔记那一类整体消失"看起来就是坏了。
   */
  vaultOnly: boolean
  elapsedMs: number
  indexed: number
}

/** quick_launcher::actions::AccountCandidate */
export interface AccountCandidate {
  itemId: string
  accountAlias: string
  usernameMasked: string
  isDefault: boolean
}

/** commands::mod::FillGrant（一次性填充授权的状态摘要；票据原文绝不进前端） */
export interface FillGrant {
  status: string
  origin: string
  expiresInSeconds: number
}

/** commands::mod::ActionReply（open_target、open_and_fill、copy_username、copy_password、connect_target、quick_action 返回） */
export interface ActionReply {
  action: string
  ok: boolean
  message: string
  clipboardClearedIn?: number
  opened?: string
  /** 目标存在多个账号且无有效默认账号时，后端返回候选而不是随机挑选 */
  candidates?: AccountCandidate[]
  fill?: FillGrant
}

/** launcher::launcher_preferences 返回（serde_json 动态对象） */
export interface LauncherPreferences {
  shortcut: string
  default: string
  enabled: boolean
  showRecentWhenEmpty: boolean
  /** quick_launcher_rank_recent_favorite：同级结果内是否按 收藏>默认>最近 微调（需求 line 294 的可配置档） */
  rankRecentFavorite: boolean
  resultLimit: number
  /** 后端 parser::syntax_help() 的浮层语法提示；group 决定分带，字段名取自解析器自己的 label */
  syntax: LauncherSyntaxHint[]
}

/** syntax 的一行：pattern 是可照抄的写法，desc 说它匹配什么 */
export interface LauncherSyntaxHint {
  group: string
  pattern: string
  desc: string
}

/** launcher::rebind / apply_enabled 返回（set_launcher_shortcut / set_launcher_enabled） */
export interface LauncherShortcutStatus {
  shortcut: string
  registered: boolean
  default: string
  hint: string
}

// —— system 命令 ——

/** get_settings 返回：[key, value, scope] 三元组数组 */
export type SettingTuple = [key: string, value: string, scope: string]

/** commands::system::ThemeView（get_theme 返回；style 是 String，由前端 asThemeStyle 判定后才采用） */
export interface ThemeView {
  style: string
  reduceMotion: boolean
}

/** commands::system::SecurityStatus（security_status 返回；dbEncrypted 只有 encrypted/unknown 两值） */
export interface SecurityStatus {
  dbEncrypted: string
  /** 数据库主密钥存放位置：本包默认为 local-file-0600；读不到标记时 unknown */
  dbKeyStore: string
  /** 该文件密钥的同意来源（见 DeviceKeyConsentStatus.consent） */
  deviceKeyConsent: DeviceKeyConsentStatus['consent']
  schemaVersion: number
  idleTimeoutMinutes: number
  maxFailedAttempts: number
  lockoutSeconds: number
  /** 当前生效值，后端已夹紧到内置下限之上，界面显示的就是登录时的判定值 */
  minPasswordLength: number
  lockOnSystemSleep: boolean
  copyPasswordEnabled: boolean
  copyPasswordRequiresReauth: boolean
  exportRequiresReauth: boolean
  revealRequiresReauth: boolean
  insecureProtocolsAllowed: boolean
  lastBackupAt: string | null
  updateSourceConfigured: boolean
  updateSourceScheme: string
  updateSignatureKeyConfigured: boolean
  extensionReady: boolean
  telemetry: string
  sessionStartedAt: number | null
}

/** commands::system::AuditRow（list_audit_events 返回） */
export interface AuditRow {
  id: string
  ts: string
  actorId: string | null
  actorNickname: string | null
  action: string
  targetType: string | null
  targetId: string | null
  result: string
  errorCode: string | null
  source: string | null
  /** 连带影响的摘要（JSON 文本）。目前只有删组会带，见 auditLabels 的 auditMetadataSummary。 */
  metadata?: string | null
}

/** commands::system::BackupInfo（create_backup / list_backups / verify_backup 返回） */
export interface BackupInfo {
  id: string
  fileName: string
  createdAt: string
  sizeBytes: number
  schemaVersion: number
  encrypted: boolean
  sha256: string
  verifiedAt: string | null
}

/** commands::system::system_info 返回（serde_json 动态对象，已剔除路径/密钥/凭据） */
export interface SystemInfo {
  appVersion: string
  os: string
  arch: string
  family: string
  schemaVersion: number
  targetCount: number
  /** 数据库主密钥存放位置（本包默认 local-file-0600） */
  dbKeyStore: string
  telemetry: string
}

/** commands::system::channel_state / extension_channel_status 返回 */
export interface ExtensionChannelStatus {
  ready: boolean
  /** 宿主清单与注册表在应用启动时自动注册，无需用户手动导入 */
  hostRegistered: boolean
  hostManifestPath: string | null
  channelFilePresent: boolean
  pendingTickets: number
  note: string
}

// —— data 命令 ——

/** data::import_template 返回 */
export interface ImportTemplate {
  csv: string
  columns: string[]
  note: string
}

/** importexport::RowError */
export interface RowError {
  rowNo: number
  code: string
  message: string
  field: string | null
}

/** importexport::ConflictHint */
export interface ConflictHint {
  rowNo: number
  targetName: string
  reason: string
}

/** importexport::ImportPreview（import_preview 返回） */
export interface ImportPreview {
  jobId: string
  filename: string
  /** 后端按内容识别出来的来源格式（csv / xlsx），界面那句"已识别为 …"要说这个真值 */
  fileFormat: string
  totalRows: number
  validRows: number
  errorRows: number
  conflictRows: number
  newTargets: number
  columns: string[]
  errors: RowError[]
  /** 冲突摘要：只给行号与目标名，不给凭据内容 */
  conflicts: ConflictHint[]
  truncated: boolean
  message: string
}

/** importexport::ImportCommitResult（import_commit 返回） */
export interface ImportCommitResult {
  jobId: string
  importedRows: number
  createdTargets: number
  createdItems: number
  /** 账号已存在、密码不同：仅更新了密码的凭据条数 */
  updatedItems: number
  /** 账号与密码都相同：整行未写入的行数 */
  unchangedRows: number
  skippedRows: number
  conflictRows: number
  errors: RowError[]
  message: string
}

/** importexport::ContainerPreview（container_preview 返回；无列头，只有计数与文件摘要） */
export interface ContainerPreview {
  filename: string
  /** 整个容器文件的 SHA-256；提交时原样带回，后端重算不符即拒（CONTAINER_STALE） */
  fingerprint: string
  totalRows: number
  validRows: number
  errorRows: number
  conflictRows: number
  newTargets: number
  /** 后端只回答"这份容器里有没有秘密列"，不带任何内容 */
  containsSecrets: boolean
  errors: RowError[]
  conflicts: ConflictHint[]
  truncated: boolean
  message: string
}

/** data::ContainerCommitOpts（container_commit 的 opts；passphrase 只在本次调用中转手） */
export interface ContainerCommitOpts {
  path: string
  passphrase: string
  fingerprint: string
  conflictPolicy: 'skip' | 'update' | 'abort'
}

/** data::ExportOpts（export_preview 的 opts；无 deny_unknown_fields，但仍按 Rust 字段发） */
export type ExportFormat = 'csv' | 'xlsx' | 'container'
/** ledger = 本台账 18 列；browser = Chrome / Edge 那五列（name,url,username,password,note） */
export type ExportShape = 'ledger' | 'browser'

export interface ExportOpts {
  includeSecrets: boolean
  targetIds?: string[] | null
  /** 缺省时后端沿用旧语义：含秘密→container，不含→csv */
  format?: ExportFormat | null
  shape?: ExportShape | null
}

/** data::ExportCommitOpts（export_commit 的 opts） */
export interface ExportCommitOpts {
  path: string
  includeSecrets: boolean
  passphrase?: string | null
  targetIds?: string[] | null
  format?: ExportFormat | null
  shape?: ExportShape | null
}

/** importexport::ExportPreview（export_preview 返回） */
export interface ExportPreview {
  targets: number
  items: number
  includeSecrets: boolean
  format: string
  columns: string[]
  warning: string
}

/** importexport::ExportResult（export_commit 返回） */
export interface ExportResult {
  path: string
  bytes: number
  items: number
  format: string
  encrypted: boolean
  sha256: string
  message: string
}

/** update::UpdateInfo（check_update / download_update / install_update 返回；signatureValid: ok/failed/unknown） */
export interface UpdateInfo {
  currentVersion: string
  latestVersion: string | null
  channel: string
  sourceUrl: string
  releaseDate: string | null
  notes: string | null
  platform: string
  arch: string
  packageSize: number | null
  /** ok / failed / unknown（未配置公钥时为 unknown，不得显示为安全） */
  signatureValid: string
  signer: string | null
  available: boolean
  downloaded: boolean
  installed: boolean
  /** 从局域网源拉取时为「主机名（http://ip:port）」，HTTPS 通道为 null */
  lanSource: string | null
  /** 是否已把安装包交给系统打开（本版本不静默替换自身） */
  opened: boolean
  message: string
}

/** lan::LanSourceView：组播发现到的同网段更新源 */
export interface LanSourceView {
  instance: string
  host: string
  ip: string
  version: string
  platform: string
  arch: string
  port: number
  /** 源版本高于本机；false 时界面必须禁用「从局域网更新」，绝不降级 */
  newerThanLocal: boolean
}

/** lan::LanStatus（lan_status / lan_set_serve 返回） */
export interface LanStatus {
  discoveryEnabled: boolean
  /** 组播监听失败原因；非空即代表只能用手填地址 */
  discoveryError: string | null
  /** 发现线程已运行毫秒数：区分「还在扫描」与「确实没有源」 */
  elapsedMs: number
  sources: LanSourceView[]
  serving: boolean
  servePort: number | null
  serveDir: string | null
  serveError: string | null
  manualSource: string | null
  localVersion: string
}

/** data::extension_host_status 返回（ready  true/false 两分支的联合） */
export interface ExtensionHostStatusReady {
  ready: true
  prepared: Record<string, unknown>
  channel: ExtensionChannelStatus
}
export interface ExtensionHostStatusFailed {
  ready: false
  code: string
  reason: string
  channel: ExtensionChannelStatus
}
export type ExtensionHostStatus = ExtensionHostStatusReady | ExtensionHostStatusFailed

/** data::extension_host_install 返回（应用启动时已自动注册，此命令用于手动重试） */
export interface ExtensionHostInstallResult {
  manifestPath: string
  hostPath: string | null
  extensionId: string | null
  extensionIdSource: string | null
  /** 已写入的注册表键（Windows）或浏览器目录（其它平台） */
  written: string[]
  failed: Array<{ browser: string; reason: string }>
  registryHint: string | null
}

/** data::extension_host_uninstall 返回 */
export interface ExtensionHostUninstallResult {
  removed: string[]
}

// —— 题库与答题助手（quiz）——
// 唯一事实来源：src-tauri/src/quiz/models.rs 的 Serialize 结构（serde camelCase）。
// 答案一律以后端裁定后的 `answerDisplay` 回显；前端不再解析/拼接答案文本。

/** 题型，与 `quiz_questions.qtype` 的 CHECK 约束逐字一致。 */
export type QuizQType = 'single' | 'multiple' | 'true_false' | 'fill_blank'

export interface QuizOption {
  key: string
  text: string
}

/** 题库列表行（quiz_list_libraries / quiz_rename_library / quiz_import_publish）。 */
export interface QuizLibraryRow {
  id: string
  name: string
  sourceFormat: string
  sourceFilename: string
  questionCount: number
  createdAt: string
  updatedAt: string
}

/** 题库详情里的一题（quiz_library_questions）。 */
export interface QuizQuestionRow {
  id: string
  libraryId: string
  seq: number
  qtype: string
  stem: string
  options: QuizOption[]
  answerDisplay: string
  tags: string[]
  confidence: number
  issues: string[]
  sourceRef: string | null
}

/** 后端分页容器（quiz::models::Page<T>）。 */
export interface QuizPaged<T> {
  items: T[]
  total: number
}

/** 题库详情的一页。单独起名是为了让 api.ts 的 `call<T>('…')` 保持单层尖括号——
 *  契约测试的正则是 `<[^>]*>`，嵌套泛型会让那条 call 扫不到、进而少一条守卫。 */
export type QuizQuestionPage = QuizPaged<QuizQuestionRow>

/** 导入任务摘要（status: review | published | discarded | failed）。 */
export interface QuizImportJob {
  id: string
  libraryName: string
  sourceFormat: string
  sourceFilename: string
  status: string
  totalRows: number
  includedRows: number
  issueRows: number
  errorCode: string | null
  createdAt: string
  updatedAt: string
  publishedLibraryId: string | null
}

/** 复核表里的一行。`issues` 是问题码，中文由 lib/quiz.ts 翻译。 */
export interface QuizImportRow {
  id: string
  seq: number
  qtype: string
  stem: string
  options: QuizOption[]
  answerDisplay: string
  tags: string[]
  confidence: number
  issues: string[]
  sourceRef: string | null
  include: boolean
  edited: boolean
}

/** quiz_import_template 返回：静态示例 CSV 与它的列名（与解析层 `TEMPLATE_COLUMNS` 逐字一致）。 */
export interface QuizImportTemplate {
  csv: string
  columns: string[]
  note: string
}

/**
 * quiz_import_job 的返回体：摘要 + **当前页**的行。
 *
 * `total` 是当前筛选（只看有问题 / 全部行）下的行数，不是任务总行数——那在 `job.totalRows`。
 */
export interface QuizImportJobDetail {
  job: QuizImportJob
  rows: QuizImportRow[]
  total: number
}

/** quiz_import_update_row 返回：改后的那一行 + 摘要（计数已刷新）。 */
export interface QuizImportRowUpdated {
  row: QuizImportRow
  job: QuizImportJob
}

/** 逐行编辑补丁：只发改动过的键，答案按用户看到的文本交回、由后端重新裁定。 */
export interface QuizImportRowPatch {
  qtype?: string
  stem?: string
  options?: QuizOption[]
  answerText?: string
  tags?: string[]
  include?: boolean
}

export type QuizBulkOp = 'set_qtype' | 'set_include' | 'exclude_low_confidence' | 'exclude_duplicates' | 'remove'

/** 批量操作（quiz_import_bulk_update 的 edit 参数）。ids 缺省 = 作用于整个任务。 */
export interface QuizBulkEdit {
  op: QuizBulkOp
  qtype?: string | null
  include?: boolean | null
  threshold?: number | null
  ids?: string[] | null
}

/**
 * 一次匹配的命中。`score` 是 0–1 的相似度，显示门槛在后端（`matcher::DISPLAY_MIN`），
 * 界面只负责展示；低于门槛的结果后端根本不会返回。
 */
export interface QuizMatchHit {
  questionId: string
  libraryId: string
  libraryName: string
  seq: number
  qtype: string
  stem: string
  options: QuizOption[]
  answerDisplay: string
  tags: string[]
  score: number
}

/**
 * OCR 引擎状态。`detail` 只说明原因（模型缺失/加载失败），截图内容永不进入这里。
 * `idle` 表示还没用过引擎；第一次识别时才加载模型。
 */
export interface QuizOcrStatus {
  state: 'idle' | 'loading' | 'ready' | 'failed' | 'unavailable'
  detail: string | null
  modelDir: string | null
}

/** 屏幕录制权限。非 macOS 平台恒为 granted；Wayland 下 supported=false。 */
export interface QuizScreenPermissionStatus {
  supported: boolean
  permission: 'granted' | 'denied' | 'unknown'
  detail: string | null
}

/** 「在光标处试一次」的结果：OCR 原文 + 命中列表 + 两段耗时。 */
export interface QuizLookup {
  text: string
  hits: QuizMatchHit[]
  ocrMs: number
  matchMs: number
}

/** 悬停助手设置（quiz::store::AssistantPreferences）。`enabled` 只由起停命令改。 */
export interface QuizAssistantPreferences {
  enabled: boolean
  /** all = 全部题库；selected = 只查 `libraryIds` 里的题库。 */
  scopeMode: 'all' | 'selected'
  dwellMs: number
  hotkey: string
  showOptions: boolean
  libraryIds: string[]
}

/** `quiz_assistant_set_preferences` 的入参：整份覆盖，字段名与后端 deny_unknown_fields 对齐。 */
export type QuizAssistantPreferencesInput = Omit<QuizAssistantPreferences, 'enabled'>

/** 助手状态：运行中与否 + 已保存的偏好 + 引擎 + 屏幕权限 + 最近一次自动停用的原因。 */
export interface QuizAssistantStatus {
  running: boolean
  preferences: QuizAssistantPreferences
  ocr: QuizOcrStatus
  screen: QuizScreenPermissionStatus
  detail: string | null
}

// —— 笔记（notes）——
// 唯一事实来源：src-tauri/src/notes/store.rs 的 Serialize 结构（serde camelCase）。
// 笔记按 created_by 隔离：别人的笔记对当前使用者一律表现为「不存在」，后端不区分两种情况。

/** 列表行：`snippet` 由后端从正文剥标签算出，前端不再解析 HTML。 */
export interface NoteSummary {
  id: string
  title: string
  snippet: string
  createdAt: string
  updatedAt: string
}

/** 一篇笔记的正文（TipTap 的 HTML）。 */
export interface NoteRecord {
  id: string
  title: string
  contentHtml: string
  createdAt: string
  updatedAt: string
}

/** 图片素材：字节存在保险库里，出站只有 data URL（CSP 的 img-src 只放 'self' 与 data:）。 */
export interface NoteAsset {
  id: string
  mime: string
  dataUrl: string
}

export interface NoteDetail {
  note: NoteRecord
  assets: NoteAsset[]
}

/** notes_import_zip 的摘要：导入是追加，不做覆盖，所以只报进来了多少。 */
export interface NoteImportResult {
  notes: number
  assets: number
}

// —— 页面库（html_pages）——
// 唯一事实来源：src-tauri/src/html_pages/store.rs 的 Serialize 结构（serde camelCase）。
// 与笔记不同，页面库是团队共用的：列表对同一把库里的所有使用者一致，created_by 只作留痕。

/** 列表行：不带正文。`byteLen` 由后端按 UTF-8 字节数算（`length()` 在 SQLite 里是字符数）。 */
export interface HtmlPageSummary {
  id: string
  title: string
  byteLen: number
  createdAt: string
  updatedAt: string
}

/** 一页的完整内容：正文原样往返，前端不做任何改写。 */
export interface HtmlPageRecord {
  id: string
  title: string
  html: string
  byteLen: number
  createdAt: string
  updatedAt: string
}

// —— 任务中心（tasks）——
// 唯一事实来源：src-tauri/src/tasks/{store.rs,runner.rs,adapters/edas/*} 的 Serialize 结构（serde camelCase）。
// 这里没有任何凭据字段：环境绑定只带 `credentialItemId` 与别名，口令永远留在保险库一侧。

export type TaskEnv = 'test' | 'prod'

/**
 * 环境档的中文名。只存这一份：任务中心页的环境开关和浮层里的任务命中都要用它。
 * 后端只下发 `test`/`prod`（见 `quick_launcher::query::TaskHit` 的说明），
 * 两处各自抄一份标签就等着漂移。
 */
export const TASK_ENV_LABELS: Record<TaskEnv, string> = {
  test: '测试环境',
  prod: '生产环境',
}

/** 任务定义（静态）：并发与环境由后端给，前端不自己数。 */
export interface TaskDefinition {
  key: string
  label: string
  envs: TaskEnv[]
  prepareConcurrency: number
  publishConcurrency: number
  /** 尝试上限由后端说一句话：界面不许自己抄一份数字。 */
  maxAttempts: number
}

export interface TaskProfileView {
  taskKey: string
  env: TaskEnv
  /** 站点形状（域名/region/字段路径/登录选择器）。非密，界面可编辑。 */
  profileJson: string
  configured: boolean
  updatedAt: string | null
  /** 管理员的「允许不安全协议」此刻是否放开。**不按环境区分**：内蒙电的生产控制台本身就是 http。 */
  insecureHttpAllowed: boolean
}

export interface TaskBinding {
  taskKey: string
  env: TaskEnv
  /** 手动覆盖的登录地址；空串表示"跟随这条凭据自己的登录地址"。 */
  loginUrl: string
  credentialItemId: string
  credentialTargetId: string
  credentialLabel: string | null
  updatedAt: string
}

export interface TaskSessionStatus {
  bound: boolean
  configured: boolean
  active: boolean
  /** 只有 Cookie 名，没有值。 */
  cookieNames: string[]
  acquiredSecondsAgo: number | null
  ttlMinutes: number
  /** 真正会去打开的登录地址与它的来源：手动覆盖 / 跟随凭据 / 取不到。 */
  loginUrl: string | null
  loginUrlSource: 'manual' | 'credential' | 'missing'
  credentialLabel: string | null
}

/** `task_probe_login` 的返回：登录走到哪一步的线索（状态名 + 主机名）。 */
export interface TaskProbeReport {
  statuses: string[]
  finalHost: string
  cookieNames: string[]
  sawForm: boolean
  authorizeVisited: boolean
  loggedIn: boolean
  apiService: string
  apiClass: string
  repoIdFound: boolean
}

export interface TaskReleaseRow {
  ordinal: number
  serviceName: string
  imageHint: string
  designatedTag: string | null
}

export interface TaskParsedNotes {
  rows: TaskReleaseRow[]
  appTars: string[]
  tablesSeen: number
  headerSeen: boolean
  truncated: boolean
}

export type TaskRunStatus =
  | 'preparing'
  | 'ready'
  | 'running'
  | 'cancelling'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled'

export type TaskItemStatus =
  | 'pending'
  | 'resolving'
  | 'ready'
  | 'publishing'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'skipped'

export interface TaskRun {
  id: string
  taskKey: string
  env: TaskEnv
  status: TaskRunStatus
  cancelRequested: boolean
  createdBy: string
}

export interface TaskRunItem {
  id: string
  ordinal: number
  itemKey: string
  displayName: string | null
  desiredTag: string | null
  imageRef: string | null
  appId: string | null
  serviceUpdatedAt: string | null
  tagUpdatedAt: string | null
  status: TaskItemStatus
  attempts: number
  message: string | null
}

export interface TaskRunDetail {
  run: TaskRun
  items: TaskRunItem[]
}

export interface TaskRunListItem {
  id: string
  taskKey: string
  env: TaskEnv
  status: TaskRunStatus
  createdBy: string
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  cancelRequested: boolean
  total: number
  ready: number
  succeeded: number
  failed: number
  skipped: number
}

export interface TaskLogRow {
  seq: number
  ts: string
  level: 'info' | 'warn' | 'error'
  itemKey: string | null
  message: string
}

/** 引擎广播的运行状态。载荷只带计数与状态，条目明细由 React Query 重取。 */
export interface TaskRunEvent {
  runId: string
  status: TaskRunStatus
  total: number
  ready: number
  succeeded: number
  failed: number
  at: number
}

export interface TaskItemEvent {
  runId: string
  itemKey: string
  status: TaskItemStatus
  attempts: number
  message: string | null
  at: number
}
