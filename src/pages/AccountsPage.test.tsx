import { pointerTap } from '../test/pointer';
import { openPicker, pickOption, pickerOptions, pickerValue } from '../test/combobox';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsPage } from './AccountsPage';
import { queryKeys } from '../lib/queryClient';
import { useLauncherNav } from '../state/launcherNav';
import type { ItemView, PagedTargets, TargetFilter, TargetRow } from '../lib/types';

/**
 * 账号中心（S 轮照原型改成主从两栏）的测试基准：
 * 左栏一次取满后端上限、右栏跟着当前系统取账号，筛选与分页都在右栏本地做。
 * 原型的类型胶囊、标签下拉、统计条、回收站与最近访问这一轮从界面撤下（源文件保留），
 * 分组筛选是 2026-12-07 点名补回的那一维，不在"撤下"名单里。
 * 所以这里既守"新结构按后端真实边界取数"，也守"撤下的那些入口和命令不再出现在这一页"。
 */
const mocks = vi.hoisted(() => ({
  listTargetsPaged: vi.fn(),
  targetItems: vi.fn(),
  setFavorite: vi.fn(),
  setDefaultCredential: vi.fn(),
  deleteItem: vi.fn(),
  deleteTarget: vi.fn(),
  openAndFill: vi.fn(),
  connectTarget: vi.fn(),
  copyUsername: vi.fn(),
  copyPassword: vi.fn(),
  targetDetail: vi.fn(),
  recentAccess: vi.fn(),
  listDeletedItems: vi.fn(),
  listGroups: vi.fn(),
  createTarget: vi.fn(),
  updateTarget: vi.fn(),
  itemDetail: vi.fn(),
  updateItem: vi.fn(),
  // 左栏三颗钮带进来的这几条：本文件只验入口与界面状态，真正的导入/导出流程由 SystemIODialog.test.tsx 打
  importPreview: vi.fn(),
  importCommit: vi.fn(),
  importTemplate: vi.fn(),
  exportCommit: vi.fn(),
  reauthenticate: vi.fn(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../lib/api')>();
  return { ...mod, api: { ...mod.api, ...mocks } };
});

// 后端 page_size 夹取 1..=200（src-tauri/src/commands/accounts.rs:126-127）
const LIST_LIMIT = 200;
// 右栏每页 10 行：原型页脚只有「共 N 条数据 + 页码」，没有每页条数下拉
const PAGE_SIZE = 10;

const ISO = '2026-01-01T00:00:00Z';

function target(i: number, over: Partial<TargetRow> = {}): TargetRow {
  return {
    id: `t-${i}`,
    targetType: i === 2 ? 'database' : 'web',
    displayName: `系统-${i}`,
    groupId: null,
    status: 'active',
    createdAt: ISO,
    updatedAt: ISO,
    credentialCount: i === 1 ? 12 : 0,
    ...over,
  };
}

function item(n: number, over: Partial<ItemView> = {}): ItemView {
  return {
    id: `i-${n}`,
    targetId: 't-1',
    accountAlias: `账号-${n}`,
    itemType: 'web',
    status: 'active',
    favorite: false,
    tags: [],
    createdAt: ISO,
    updatedAt: ISO,
    version: 1,
    isDefaultForCurrentUser: false,
    usernameMasked: `u${n}****`,
    hasPassword: true,
    hasToken: false,
    hasPrivateKey: false,
    canReveal: true,
    ...over,
  };
}

/** t-1 下 12 条：跨过一页，才能同时验分页与"筛选后页数变少"。
 *  5 号是终端、6 号是数据库：这两类都不该走填充票（后端只对 web 发票据）。 */
const T1_ITEMS: ItemView[] = Array.from({ length: 12 }, (_, k) =>
  item(k + 1, {
    favorite: k + 1 === 3,
    isDefaultForCurrentUser: k + 1 === 1,
    itemType: k + 1 === 5 ? 'terminal' : k + 1 === 6 ? 'database' : 'web',
    status: k + 1 === 7 ? 'disabled' : 'active',
  }),
);

const TARGETS: TargetRow[] = [target(1), target(2)];

/** 顺带把 QueryClient 交出来：要模拟"别处（弹窗）改了分组 → invalidate 触发本页重取"这类跨组件联动，
 *  只改 mock 的返回值是不会让 react-query 重取的。 */
function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  return { qc, ...render(
    <QueryClientProvider client={qc}>
      <AccountsPage />
    </QueryClientProvider>,
  ) };
}

/** 表格本体（role=table 那一片），用它把行查询限定在当前视图里。 */
function table() {
  return screen.getByRole('table', { name: '当前系统的托管账号' });
}

function rows() {
  return within(table()).getAllByRole('row').slice(1);
}

beforeEach(() => {
  Object.values(mocks).forEach((fn) => fn.mockReset());
  // 导航 store 是模块级的，不清就会把上一条用例带过来的那一条漏到下一条里
  useLauncherNav.getState().clear();
  mocks.listTargetsPaged.mockImplementation(
    (_f: TargetFilter, p: number, ps: number): Promise<PagedTargets> =>
      Promise.resolve({ rows: TARGETS.slice(0, ps), total: TARGETS.length, page: p, pageSize: ps }),
  );
  mocks.targetItems.mockImplementation((id: string) =>
    Promise.resolve(id === 't-1' ? T1_ITEMS : []),
  );
  mocks.setFavorite.mockResolvedValue(undefined);
  mocks.setDefaultCredential.mockResolvedValue(undefined);
  mocks.deleteItem.mockResolvedValue(undefined);
  mocks.deleteTarget.mockResolvedValue(undefined);
  mocks.openAndFill.mockResolvedValue({ ok: true, message: '已打开' });
  mocks.connectTarget.mockResolvedValue({ ok: true, message: '已按配置的工具跳转' });
  mocks.copyUsername.mockResolvedValue({ ok: true, message: '用户名已复制到剪贴板' });
  mocks.copyPassword.mockResolvedValue({ ok: true, message: '密码已复制到剪贴板' });
  mocks.targetDetail.mockImplementation((id: string) =>
    Promise.resolve({
      target: { ...target(1), id },
      meta: { url: '', allowedOrigin: '', host: '', port: '', databaseName: '', tenant: '', vendor: '', protocol: '', extra: {} },
      items: [],
      insecureProtocol: false,
      fillAvailable: false,
    }),
  );
  mocks.listGroups.mockResolvedValue([]);
  mocks.updateTarget.mockImplementation((id: string) => Promise.resolve({ ...target(1), id }));
  mocks.itemDetail.mockImplementation((id: string) =>
    Promise.resolve({
      ...item(2, { id }),
      username: 'ops-2',
      note: '',
      authMethod: 'password',
      browserHint: '',
      loginUrlOverride: '',
      confirmBeforeFill: false,
      canUpdate: true,
    }),
  );
  mocks.updateItem.mockImplementation((id: string) => Promise.resolve({ ...item(2, { id }) }));
});

describe('主从两栏的取数与选中', () => {
  it('左栏按第 1 页 / 每页 200 条取一次系统，右栏跟着第一个系统取账号', async () => {
    renderPage();
    await screen.findByText('账号-1');

    expect(mocks.listTargetsPaged).toHaveBeenCalledTimes(1);
    const [filter, page, pageSize] = mocks.listTargetsPaged.mock.calls[0] as [TargetFilter, number, number];
    expect(page).toBe(1);
    expect(pageSize).toBe(LIST_LIMIT);
    // 左栏只带 groupId 这一维（2026-12-07 补回分组筛选）：Rust 侧 TargetFilter 是
    // deny_unknown_fields，多发的键是硬运行时错误，所以这里用 toEqual 精确锁死字段集合。
    // 未筛选必须是 null 而不是 ''——后端 `?2 IS NULL OR t.group_id = ?2`，发 '' 会把结果筛空。
    expect(filter).toEqual({ groupId: null, unassignedOnly: false });

    expect(mocks.targetItems).toHaveBeenCalledWith('t-1');
    // 默认选中第一项要让人看得见，而不只是"逻辑上选中了"
    const first = screen.getByRole('button', { name: /系统-1/ });
    expect(first).toHaveAttribute('aria-current', 'true');
    // 术语免责那句钉在真正上屏的那一行：PAGE_META.accounts.desc 这一轮没有渲染落点，
    // 只断言那枚常量会放过"把界面上这句话改没了"，所以这里读的是右栏副标题本身。
    const subtitle = screen.getByRole('heading', { level: 2 }).parentElement;
    expect(subtitle?.textContent).toContain('不是本软件的登录凭据');
  });

  it('挑一个分组筛左栏：只带 groupId 重取系统，右栏跟着落到筛出的第一条', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    renderPage();
    await screen.findByText('账号-1');

    openPicker('分组筛选');
    expect(pickerOptions('分组筛选')).toEqual(['全部分组', '未分组', '办公系统']);
    pickOption('分组筛选', '办公系统');

    await waitFor(() => expect(mocks.listTargetsPaged).toHaveBeenCalledTimes(2));
    const [filter] = mocks.listTargetsPaged.mock.calls[1] as [TargetFilter, number, number];
    expect(filter).toEqual({ groupId: 'g1', unassignedOnly: false });
    expect(pickerValue('分组筛选')).toBe('办公系统');
  });

  it('筛着用掉的分组被删掉后自动清回全部：否则左栏空着且看不出是被筛空的', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    const { qc } = renderPage();
    await screen.findByText('账号-1');

    pickOption('分组筛选', '办公系统');
    await waitFor(() => expect(mocks.listTargetsPaged).toHaveBeenCalledTimes(2));

    // 弹窗里删掉了这一组 → 分组缓存作废、list_groups 重取回来少了它
    mocks.listGroups.mockResolvedValue([]);
    mocks.listTargetsPaged.mockImplementation((f: TargetFilter) =>
      Promise.resolve(
        f.groupId
          ? { rows: [], total: 0, page: 1, pageSize: LIST_LIMIT }
          : { rows: [target(1)], total: 1, page: 1, pageSize: LIST_LIMIT },
      ),
    );
    void qc.invalidateQueries({ queryKey: queryKeys.groups });

    // 不能拿 toHaveBeenCalledWith 断言：首取本来就是"两个条件都不筛"，那条断言会被第 0 次调用白判过
    await waitFor(() => expect(mocks.listTargetsPaged.mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    const [lastFilter] = mocks.listTargetsPaged.mock.calls.slice(-1)[0] as [TargetFilter, number, number];
    expect(lastFilter).toEqual({ groupId: null, unassignedOnly: false });
    expect(pickerValue('分组筛选')).toBe('全部分组');
  });

  it('选「未分组」：按 unassignedOnly 重取，且这一档不会被"分组已被删"那条清理误伤', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    const { qc } = renderPage();
    await screen.findByText('账号-1');

    pickOption('分组筛选', '未分组');
    await waitFor(() => expect(mocks.listTargetsPaged).toHaveBeenCalledTimes(2));
    const [filter] = mocks.listTargetsPaged.mock.calls[1] as [TargetFilter, number, number];
    // 哨兵值只在界面内部流转，绝不作为 groupId 发给后端
    expect(filter).toEqual({ groupId: null, unassignedOnly: true });
    expect(pickerValue('分组筛选')).toBe('未分组');

    // 那一档不是分组 id：缓存重取（甚至取回空表）都不该把它清回「全部分组」
    mocks.listGroups.mockResolvedValue([]);
    void qc.invalidateQueries({ queryKey: queryKeys.groups });
    await waitFor(() => expect(mocks.listGroups).toHaveBeenCalledTimes(2));
    expect(pickerValue('分组筛选')).toBe('未分组');
    const [still] = mocks.listTargetsPaged.mock.calls.slice(-1)[0] as [TargetFilter, number, number];
    expect(still).toEqual({ groupId: null, unassignedOnly: true });
  });

  it('行副标题把所属分组放在最前，且截断了也能从 title 读全', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    mocks.listTargetsPaged.mockResolvedValue({ rows: [target(1, { groupId: 'g1' })], total: 1, page: 1, pageSize: LIST_LIMIT });
    renderPage();

    const row = await screen.findByRole('button', { name: /系统-1/ });
    const meta = row.querySelector('.sys-meta');
    expect(meta?.textContent).toBe('办公系统 · 网页 · 12个账号');
    // .sys-meta 是 nowrap+ellipsis：240px 列里必然截断，完整串只能靠 title 兜
    expect(meta?.getAttribute('title')).toBe('办公系统 · 网页 · 12个账号');
  });

  it('未归组的行不写「未分组」占位，直接以类型开头', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    mocks.listTargetsPaged.mockResolvedValue({ rows: [target(2)], total: 1, page: 1, pageSize: LIST_LIMIT });
    renderPage();

    const row = await screen.findByRole('button', { name: /系统-2/ });
    const meta = row.querySelector('.sys-meta');
    expect(meta?.textContent).toBe('数据库 · 0个账号');
    expect(meta?.textContent, '交付方 2026-12-07 定的口径：没归组就不显示这一段').not.toContain('未分组');
  });

  it('组表还没查回来时不编组名：那一行退回不显示分组段', async () => {
    mocks.listGroups.mockResolvedValue([]);
    mocks.listTargetsPaged.mockResolvedValue({ rows: [target(1, { groupId: 'g-gone' })], total: 1, page: 1, pageSize: LIST_LIMIT });
    renderPage();

    const row = await screen.findByRole('button', { name: /系统-1/ });
    // id 认不出名字 ≠ 未归组：宁可少显示一段，也不要凭空念出一个组名
    expect(row.querySelector('.sys-meta')?.textContent).toBe('网页 · 12个账号');
  });

  it('右栏副标题带上当前系统的分组，术语免责那句不被挤掉', async () => {
    mocks.listGroups.mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 1, parentId: null }]);
    mocks.listTargetsPaged.mockResolvedValue({ rows: [target(1, { groupId: 'g1' })], total: 1, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    // 先等系统行出来：标题在首帧就是「未选择系统」，findByRole 会立刻命中那个占位而不是等数据
    await screen.findByRole('button', { name: /系统-1/ });

    const subtitle = screen.getByRole('heading', { level: 2 }).parentElement;
    expect(subtitle?.textContent).toContain('办公系统 · 当前系统下的所有托管账号');
    expect(subtitle?.textContent).toContain('不是本软件的登录凭据');
    // 分组走副标题而不是标题：h2 是标题的可及名，另有按名字查它的用例
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('系统-1');
  });

  it('点左栏另一个系统：右栏换 id 取数，页码回到第 1 页', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText('账号-11');

    fireEvent.click(screen.getByRole('button', { name: /系统-2/ }));
    await waitFor(() => expect(mocks.targetItems).toHaveBeenCalledWith('t-2'));
    // t-2 一条账号也没有，右栏必须落到"这个系统下还没有账号"那句，而不是停在第 2 页的空气上
    expect(await screen.findByText(/该系统下还没有账号/)).toBeInTheDocument();
  });

  it('浮层「查看详情」跳过来时：选中那条系统、把带过来的关键字填进右栏筛选，只剩那一条', async () => {
    // 交付方 2026-10-20 指定的落点：「点击查看详情,后直接跳转到这个页面搜索出当前搜索的信息」——
    // 是"落到这一页、把那条筛出来"，不是弹一只抽屉。
    useLauncherNav.getState().open({ page: 'accounts', targetId: 't-1', itemId: 'i-5', keyword: '账号-5' });
    renderPage();
    const input = await screen.findByPlaceholderText('搜索账号名称...');
    expect(input).toHaveValue('账号-5');
    // 筛选必须是看得见的：搜索框收起着却带着关键字过滤，等于一个隐形的收窄（本页另有一条用例专门守收起即清）
    expect(screen.getByRole('button', { name: '搜索账号名称' })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].textContent).toContain('账号-5');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.targetDetail).not.toHaveBeenCalled();
    // 消费完必须清空：下一次进这一页不该被上一次那条拽走
    expect(useLauncherNav.getState().pending).toBeNull();
  });

  /**
   * 这一枚 store 现在流转的是五种落点的载荷（笔记/题库/工具/任务中心都从它过）。
   * 账号页必须只认 `page === 'accounts'` 那一条：别的页的导航如果也被这里吃掉，
   * 结果是主窗停在账号中心、而那条笔记永远打不开——且全程没有任何报错。
   */
  it('别页的导航载荷不动本页的选中与筛选', async () => {
    useLauncherNav.getState().open({ page: 'notes', noteId: 'n-9' });
    renderPage();
    // 就绪判据用右栏那张表（"系统-1"这串在左栏与右栏标题里都出现，等它会撞到多个元素）。
    // 左栏照常渲染、右栏仍是默认选中那套；搜索框保持它默认的收起态——
    // 本页要是误吃了这条笔记导航，它会带着一个凭空出现的关键字被打开（上面那条用例守的正是那个形状）
    await screen.findByRole('table', { name: '当前系统的托管账号' });
    expect(screen.queryByPlaceholderText('搜索账号名称...')).toBeNull();
    // 不是本页的那一条不消费：留给真正的那一页去取
    expect(useLauncherNav.getState().pending).toEqual({ page: 'notes', noteId: 'n-9' });
  });

  it('系统数超过载入数时如实播报缺口，句里是 260 与 200 这两个真数', async () => {
    const many = Array.from({ length: 260 }, (_, k) => target(k + 1));
    mocks.listTargetsPaged.mockResolvedValue({ rows: many.slice(0, LIST_LIMIT), total: 260, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    const note = await screen.findByText(/本页载入 200 个系统/);
    expect(note.textContent).toContain('260');
    expect(note.textContent).toContain('单次最多取 200 个');
    // 没有翻页可翻，就绝不能说这是"全部"
    expect(note.textContent).not.toContain('全部');
  });

  it('后端系统数为 0 时只给左栏空态，右栏不给账号表的数据', async () => {
    mocks.listTargetsPaged.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    expect(await screen.findByText(/还没有接入系统/)).toBeInTheDocument();
    expect(mocks.targetItems).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '未选择系统' })).toBeInTheDocument();
  });
});

describe('右栏的关键字、只看关注与分页', () => {
  it('搜索钮展开输入框，关键字同时匹配账号名称与脱敏用户名，页脚把两个数都说出来', async () => {
    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    const input = screen.getByPlaceholderText('搜索账号名称...');
    fireEvent.change(input, { target: { value: '账号-11' } });

    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(2));
    expect(within(table()).getByRole('row', { name: /账号-11/ })).toBeInTheDocument();
    const info = within(table()).getByRole('status');
    expect(info.textContent).toContain('共 1 条数据');
    expect(info.textContent).toContain('本系统合计 12 条');
  });

  it('收起搜索钮顺手清空关键字，列表不会被一个看不见的条件继续收窄', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    fireEvent.change(screen.getByPlaceholderText('搜索账号名称...'), { target: { value: '账号-11' } });
    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(1 + PAGE_SIZE));
    // 收起后回到整册 12 条：页脚那两个数得跟着变，第 2 页的两条靠翻页而不是靠残留的关键字
    expect(within(table()).getByRole('status').textContent).toContain('共 12 条数据');
    expect(within(table()).getByRole('status').textContent).not.toContain('本系统合计');
    expect(screen.queryByPlaceholderText('搜索账号名称...')).toBeNull();
  });

  it('空着点别处就收回图标：输入框离焦且没输入任何东西时自己收起来', async () => {
    // 交付方 2026-10-21：「这个搜索框当用户没有输入任何东西后,然后点击其他地方后需要再次收缩回图标」
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    const input = screen.getByPlaceholderText('搜索账号名称...');
    // 只点了空格也算没输入：收起来时一并清掉，别把看不见的条件留在筛选里
    fireEvent.change(input, { target: { value: '   ' } });

    fireEvent.blur(input);

    expect(screen.queryByPlaceholderText('搜索账号名称...')).toBeNull();
    expect(screen.getByRole('button', { name: '搜索账号名称' })).toHaveAttribute('aria-expanded', 'false');
    expect(within(table()).getAllByRole('row')).toHaveLength(1 + PAGE_SIZE);
  });

  it('已经输入了关键字就不收回：离焦后输入框与筛出的结果都还在', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    const input = screen.getByPlaceholderText('搜索账号名称...');
    fireEvent.change(input, { target: { value: '账号-11' } });

    fireEvent.blur(input);

    expect(screen.getByPlaceholderText('搜索账号名称...')).toHaveValue('账号-11');
    expect(screen.getByRole('button', { name: '搜索账号名称' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(table()).getAllByRole('row')).toHaveLength(2);
  });

  it('空着时点那颗搜索钮仍是"收起"：离焦先收、随后的点击不能再把它弹开', async () => {
    // 真机上 mousedown 先让输入框离焦、再触发按钮的 click。离焦就收的话，
    // 按钮拿到的 searchOpen 已经是 false，点一下就"收起→展开"白点一次。
    renderPage();
    await screen.findByText('账号-1');
    const toggle = screen.getByRole('button', { name: '搜索账号名称' });
    fireEvent.click(toggle);
    const input = screen.getByPlaceholderText('搜索账号名称...');

    fireEvent.blur(input, { relatedTarget: toggle });
    fireEvent.click(toggle);

    expect(screen.queryByPlaceholderText('搜索账号名称...')).toBeNull();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('「只看关注」pressed 状态与结果集一致：只有关注那条留下', async () => {
    renderPage();
    await screen.findByText('账号-1');
    const star = screen.getByRole('button', { name: '只看关注' });
    expect(star).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(star);
    expect(star).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(2));
    expect(within(table()).getByRole('row', { name: /账号-3/ })).toBeInTheDocument();
    expect(within(table()).queryByText('账号-1')).toBeNull();
  });

  it('12 条按每页 10 条翻页，当前页码带 aria-current，第二页只剩 2 条', async () => {
    renderPage();
    await screen.findByText('账号-1');
    expect(rows()).toHaveLength(PAGE_SIZE);
    expect(screen.getByRole('status').textContent).toContain('共 12 条数据');

    const next = screen.getByRole('button', { name: '下一页' });
    fireEvent.click(next);
    await screen.findByText('账号-11');
    expect(rows()).toHaveLength(12 - PAGE_SIZE);
    expect(screen.getByRole('button', { name: '2' })).toHaveAttribute('aria-current', 'page');
    // 到末页了，下一页必须是禁用而不是绕回第 1 页
    expect(next).toBeDisabled();
    expect(screen.getByRole('button', { name: '上一页' })).not.toBeDisabled();
  });

  it('先翻到第 2 页再收窄条件：页码回落到末页，不会停在越界处显示空表', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText('账号-11');

    fireEvent.click(screen.getByRole('button', { name: '只看关注' }));
    await waitFor(() => expect(within(table()).getAllByRole('row')).toHaveLength(2));
    expect(within(table()).getByRole('row', { name: /账号-3/ })).toBeInTheDocument();
  });

  it('筛不到账号时，空态要点出「只看关注」这一条件还开着（系统下本来没账号是另一句）', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '搜索账号名称' }));
    fireEvent.change(screen.getByPlaceholderText('搜索账号名称...'), { target: { value: '不存在' } });
    const tip = await screen.findByText(/未找到匹配的账号/);
    expect(tip.textContent).not.toContain('只看关注');

    fireEvent.click(screen.getByRole('button', { name: '只看关注' }));
    // 两个条件同时开着时，那句必须点出「只看关注」，否则人会以为只有关键字没用上
    await waitFor(() =>
      expect(screen.getByText(/未找到匹配的账号/).textContent).toContain('（已开启「只看关注」）'),
    );
    expect(screen.getByText(/未找到匹配的账号/)).toBe(tip);
  });
});

describe('行内四颗动作钮只说后端做得到的事', () => {
  it('普通凭据「打开」走 openAndFill(当前系统, 该账号)', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '打开并填充 账号-2' }));
    await waitFor(() => expect(mocks.openAndFill).toHaveBeenCalledWith('t-1', 'i-2'));
  });

  it('终端类凭据的「打开」是连终端，不走填充', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '连接终端 账号-5' }));
    await waitFor(() => expect(mocks.connectTarget).toHaveBeenCalledWith('i-5'));
    expect(mocks.openAndFill).not.toHaveBeenCalled();
  });

  /**
   * 数据库类以前点这颗按钮是死的：它走 openAndFill，而后端的填充票对非 web 直接判无效输入
   * （quick_launcher/actions.rs::issue_fill_ticket）。这一轮把它接到 connect_target 的引擎档那条路上。
   */
  it('数据库类凭据交给工具档那条路，绝不请求填充票', async () => {
    renderPage();
    await screen.findByText('账号-1');
    const button = screen.getByRole('button', { name: '用数据库工具打开 账号-6' });
    expect(button.getAttribute('title')).toContain('系统默认');
    fireEvent.click(button);
    await waitFor(() => expect(mocks.connectTarget).toHaveBeenCalledWith('i-6'));
    expect(mocks.openAndFill).not.toHaveBeenCalled();
  });

  /** 2026-12-08 新加的两档：应用要真的给出「打开应用」这条可点的路，其他类则明确不需要打开。 */
  it('「应用」那颗钮叫「打开应用」且可点；「其他」那颗收掉并说明不需要打开', async () => {
    mocks.targetItems.mockResolvedValue([
      item(90, { id: 'i-app', accountAlias: '本机应用', itemType: 'application' }),
      item(91, { id: 'i-other', accountAlias: '别的登记', itemType: 'generic_secret' }),
    ]);
    renderPage();

    const app = await screen.findByRole('button', { name: '打开应用 本机应用' });
    expect(app.getAttribute('title')).toContain('应用地址');
    expect(app).toBeEnabled();
    // 应用走的是既有的跳转钮那条路（connect_target），不是填充票——路径不是网页 origin
    fireEvent.click(app);
    await waitFor(() => expect(mocks.connectTarget).toHaveBeenCalledWith('i-app'));
    expect(mocks.openAndFill).not.toHaveBeenCalled();

    const other = screen.getByRole('button', { name: '打开 别的登记' });
    expect(other).toBeDisabled();
    expect(other.getAttribute('title')).toContain('该类型不需要打开');
  });

  it('停用账号：徽标写停用，打开钮禁用并说明要先启用', async () => {
    renderPage();
    await screen.findByText('账号-7');
    const row = within(table()).getByRole('row', { name: /账号-7/ });
    expect(within(row).getByText('停用')).toHaveClass('is-disabled');
    const open = within(row).getByRole('button', { name: '打开并填充 账号-7' });
    expect(open).toBeDisabled();
    expect(open.getAttribute('title')).toContain('先启用');
  });

  it('设为默认带上当前系统与账号 id', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '设为默认 账号-2' }));
    await waitFor(() => expect(mocks.setDefaultCredential).toHaveBeenCalledWith('t-1', 'i-2'));
  });

  it('当前默认那颗禁用，且 title 说出"再设别的即取消本条"——界面上不出现「取消默认」这种兑不出来的承诺', async () => {
    renderPage();
    await screen.findByText('账号-1');
    const btn = screen.getByRole('button', { name: '设为默认 账号-1' });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(btn.getAttribute('title')).toContain('把其它账号设为默认即取消本条');
    expect(document.body.textContent).not.toContain('取消默认');
  });

  it('关注钮双向：未关注传 true，已关注传 false', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '关注 账号-1' }));
    await waitFor(() => expect(mocks.setFavorite).toHaveBeenCalledWith('i-1', true));

    fireEvent.click(screen.getByRole('button', { name: '取消关注 账号-3' }));
    await waitFor(() => expect(mocks.setFavorite).toHaveBeenCalledWith('i-3', false));
  });

  it('「打开默认账号」在没有默认时禁用，title 指回行内那颗钮', async () => {
    mocks.targetItems.mockResolvedValue([item(1, { isDefaultForCurrentUser: false })]);
    renderPage();
    await screen.findByText('账号-1');
    const btn = screen.getByRole('button', { name: '打开默认账号' });
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toContain('先在账号行上点「设为默认」');
  });

  it('账号名称双击复制用户名、单击不拉抽屉', async () => {
    // 交付方 2026-10-21：「账号列无需点击拉出抽屉,可以改为账号列双击复制(即复制用户名的功能)」
    renderPage();
    await screen.findByText('账号-1');
    const name = screen.getByText('账号-2');

    fireEvent.click(name);
    expect(mocks.copyUsername).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.doubleClick(name);
    await waitFor(() => expect(mocks.copyUsername).toHaveBeenCalledWith('i-2'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('操作列的复制用户名/复制密码各发各的命令', async () => {
    renderPage();
    await screen.findByText('账号-1');
    fireEvent.click(screen.getByRole('button', { name: '复制用户名 账号-2' }));
    await waitFor(() => expect(mocks.copyUsername).toHaveBeenCalledWith('i-2'));
    expect(mocks.copyPassword).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '复制密码 账号-2' }));
    await waitFor(() => expect(mocks.copyPassword).toHaveBeenCalledWith('i-2'));
  });

  it('复制钮跟着权限走：无查看秘密权限时两颗都不出现，没有密码时只剩用户名那颗', async () => {
    mocks.targetItems.mockResolvedValue([
      item(1, { canReveal: false }),
      item(2, { hasPassword: false }),
    ]);
    renderPage();
    await screen.findByText('账号-1');

    const noReveal = within(table()).getByRole('row', { name: /账号-1/ });
    expect(within(noReveal).queryByRole('button', { name: '复制用户名 账号-1' })).toBeNull();
    expect(within(noReveal).queryByRole('button', { name: '复制密码 账号-1' })).toBeNull();

    const noPassword = within(table()).getByRole('row', { name: /账号-2/ });
    expect(within(noPassword).getByRole('button', { name: '复制用户名 账号-2' })).toBeInTheDocument();
    expect(within(noPassword).queryByRole('button', { name: '复制密码 账号-2' })).toBeNull();
  });
});

describe('删除入口在页面上，且先确认再动手', () => {
  it('行内删除先弹确认：取消不发命令，确认后才软删除该账号', async () => {
    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '删除 账号-2' }));
    const card = await screen.findByRole('dialog', { name: '删除账号' });
    expect(card.textContent).toContain('账号-2');
    expect(card.textContent).toContain('软删除');
    expect(mocks.deleteItem).not.toHaveBeenCalled();

    fireEvent.click(within(card).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除账号' })).toBeNull());
    expect(mocks.deleteItem).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '删除 账号-2' }));
    const again = await screen.findByRole('dialog', { name: '删除账号' });
    fireEvent.click(within(again).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(mocks.deleteItem).toHaveBeenCalledWith('i-2'));
  });

  it('删除当前系统：确认框说出会带走多少账号，确认后右栏回落到下一个系统', async () => {
    let removed: string | null = null;
    mocks.listTargetsPaged.mockImplementation((_f: TargetFilter, p: number, ps: number): Promise<PagedTargets> => {
      const left = TARGETS.filter((t) => t.id !== removed);
      return Promise.resolve({ rows: left.slice(0, ps), total: left.length, page: p, pageSize: ps });
    });
    mocks.deleteTarget.mockImplementation((id: string) => {
      removed = id;
      return Promise.resolve(undefined);
    });

    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '删除当前系统' }));
    const card = await screen.findByRole('dialog', { name: '删除系统' });
    expect(card.textContent).toContain('系统-1');
    expect(card.textContent).toContain('12 个账号');
    expect(mocks.deleteTarget).not.toHaveBeenCalled();

    fireEvent.click(within(card).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(mocks.deleteTarget).toHaveBeenCalledWith('t-1'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除系统' })).toBeNull());
    // 被删的系统离开左栏后，右栏必须真的换到下一个系统，而不是继续对着已删 id 取数
    expect(await screen.findByRole('heading', { level: 2 })).toHaveTextContent('系统-2');
    expect(await screen.findByText(/该系统下还没有账号/)).toBeInTheDocument();
  });

  it('一个系统都没有时「删除当前系统」禁用，title 说明要先选系统', async () => {
    mocks.listTargetsPaged.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    await screen.findByText(/还没有接入系统/);

    const btn = screen.getByRole('button', { name: '删除当前系统' });
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toContain('请先选择一个系统');
  });
});

describe('编辑入口摆在这一页上（交付方 2026-10-19：原先只有点名称→抽屉→卡片，用户找不到）', () => {
  it('行内「编辑」直接打开那条账号的编辑弹窗，改别名后只提交改过的那一栏', async () => {
    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '编辑 账号-2' }));
    // 弹窗先渲染加载态，等到表单那栏出现才算真打开
    await screen.findByLabelText('账号别名');
    const card = screen.getByRole('dialog', { name: '修改账号' });
    expect(mocks.itemDetail).toHaveBeenCalledWith('i-2');

    fireEvent.change(within(card).getByLabelText('账号别名'), { target: { value: '账号-2改' } });
    fireEvent.click(within(card).getByRole('button', { name: '保存改动' }));

    await waitFor(() => expect(mocks.updateItem).toHaveBeenCalledWith('i-2', { accountAlias: '账号-2改' }));
    // 只改别名不许把已存密码一起提交出去——password 这个键压根不在补丁里
    expect(mocks.updateItem.mock.calls[0][1]).not.toHaveProperty('password');
  });

  it('停用账号那一行的「编辑」照样可用：改内容和启不启用是两条命令', async () => {
    renderPage();
    await screen.findByText('账号-7');
    const row = within(table()).getByRole('row', { name: /账号-7/ });
    expect(within(row).getByRole('button', { name: '打开并填充 账号-7' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: '编辑 账号-7' })).toBeEnabled();
  });

  it('右栏「编辑系统」带着当前系统打开那张表：初值回显，保存走 update_target', async () => {
    mocks.targetDetail.mockImplementation((id: string) =>
      Promise.resolve({
        target: { ...target(1), id },
        meta: {
          url: 'https://oa.example.cn',
          allowedOrigin: 'https://oa.example.cn',
          host: 'oa.example.cn',
          port: '',
          databaseName: '',
          tenant: '',
          vendor: '',
          protocol: 'https',
          extra: {},
        },
        items: [],
        insecureProtocol: false,
        fillAvailable: true,
      }),
    );
    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '编辑当前系统' }));
    await screen.findByLabelText('系统名称');
    const card = screen.getByRole('dialog', { name: '编辑系统' });
    expect(mocks.targetDetail).toHaveBeenCalledWith('t-1');
    expect(within(card).getByLabelText('系统名称')).toHaveValue('系统-1');
    expect(within(card).getByLabelText('登录地址 (URL)')).toHaveValue('https://oa.example.cn');

    fireEvent.change(within(card).getByLabelText('系统名称'), { target: { value: '蒙电OA' } });
    fireEvent.click(within(card).getByRole('button', { name: '保存修改' }));

    await waitFor(() =>
      expect(mocks.updateTarget).toHaveBeenCalledWith('t-1', expect.objectContaining({ displayName: '蒙电OA' })),
    );
    expect(mocks.createTarget).not.toHaveBeenCalled();
  });

  it('一个系统都没选中时「编辑系统」禁用，title 说明要先选系统', async () => {
    mocks.listTargetsPaged.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    await screen.findByText(/还没有接入系统/);

    const btn = screen.getByRole('button', { name: '编辑当前系统' });
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toContain('请先选择一个系统');
  });
});

describe('这一轮撤下的入口不在本页留下残影', () => {
  it('类型胶囊、标签下拉、统计条、回收站、最近访问都查不到，且相关命令一次都不发', async () => {
    renderPage();
    await screen.findByText('账号-1');

    expect(screen.queryByRole('tab', { name: '数据库' })).toBeNull();
    expect(screen.queryByLabelText('标签筛选')).toBeNull();
    // 分组筛选是 2026-12-07 点名补回的那一维（分组从此能建能改名，筛它才有意义），
    // 其余几维仍是撤下状态，不许跟着悄悄长回来
    expect(screen.getByRole('combobox', { name: '分组筛选' })).toBeInTheDocument();
    expect(screen.queryByLabelText('每页条数')).toBeNull();
    expect(screen.queryByText('回收站')).toBeNull();
    expect(screen.queryByText('最近访问')).toBeNull();
    expect(screen.queryByText(/本软件用户/)).toBeNull();

    await waitFor(() => expect(mocks.targetItems).toHaveBeenCalled());
    expect(mocks.recentAccess).not.toHaveBeenCalled();
    expect(mocks.listDeletedItems).not.toHaveBeenCalled();
  });

  it('导出下拉按原型展开成两行（导出 Excel / 导出 CSV），点开的是格式不同的同一张导出卡', async () => {
    renderPage();
    await screen.findByText('账号-1');
    // Popover 是展开才挂载：菜单收起时这两行不在 DOM 里
    expect(screen.queryByText('导出 Excel')).toBeNull();

    pointerTap(screen.getByRole('button', { name: '导出系统' }));
    const menu = await screen.findByRole('menu', { name: '导出系统' });
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['导出 Excel', '导出 CSV']);

    fireEvent.click(within(menu).getByRole('menuitem', { name: '导出 Excel' }));
    const card = await screen.findByRole('dialog', { name: '导出 Excel' });
    expect(card.textContent).toContain('Excel (.xlsx)');
    expect(card.textContent).not.toContain('CSV (.csv)');
    expect(card.textContent).toContain('当前系统「系统-1」下的所有账号凭据');
    // 明文密码那一档默认勾着（原型 851 行那条 checked），勾着就必须把风险说出来
    expect(within(card).getByRole('checkbox', { name: /包含明文密码/ })).toBeChecked();
    expect(within(card).getByRole('alert').textContent).toContain('拿到文件就等于拿到全部口令');
    // 勾掉时那句风险告警必须跟着撤，换成"password 列留空"这句实话
    fireEvent.click(within(card).getByRole('checkbox', { name: /包含明文密码/ }));
    expect(within(card).queryByRole('alert')).toBeNull();
    expect(card.textContent).toContain('password 列留空');
    // 选了格式不等于选了目的地：目的地没选时点「确认导出」只会得到那句提示，不会写出半份文件
    fireEvent.click(within(card).getByRole('button', { name: '确认导出' }));
    expect(await within(card).findByText('请先选择保存路径。')).toBeInTheDocument();
  });

  it('导入那颗打开「导入系统与账号」：未识别出文件前「开始导入」是禁的', async () => {
    renderPage();
    await screen.findByText('账号-1');

    fireEvent.click(screen.getByRole('button', { name: '导入系统' }));
    const card = await screen.findByRole('dialog', { name: '导入系统与账号' });
    expect(within(card).getByText('点击或将文件拖拽至此区域')).toBeInTheDocument();
    expect(card.textContent).toContain('支持 CSV / XLSX 格式导入，格式按文件内容自动识别');
    expect(within(card).getByRole('button', { name: '开始导入' })).toBeDisabled();
    expect(mocks.importPreview).not.toHaveBeenCalled();
    expect(within(card).queryByRole('button', { name: '到导入导出页' })).toBeNull();
  });

  it('有系统时「添加账号」可用，「新增系统」点开建系统弹窗', async () => {
    renderPage();
    await screen.findByText('账号-1');
    expect(screen.getByRole('button', { name: '添加账号' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '新增系统' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('一个系统都没有时「添加账号」禁用，title 说明要先选系统', async () => {
    mocks.listTargetsPaged.mockResolvedValue({ rows: [], total: 0, page: 1, pageSize: LIST_LIMIT });
    renderPage();
    await screen.findByText(/还没有接入系统/);
    const plus = screen.getByRole('button', { name: '添加账号' });
    expect(plus).toBeDisabled();
    expect(plus.getAttribute('title')).toContain('请先选择一个系统');
  });
});
