import { TARGET_TYPE_LABELS, type KnownTargetType } from '../../lib/types';
import { chooseOption, selectOptions, selectValue } from '../../test/select';
import { pickerOptions, pickerValue, pressIn, typeInto, closePicker, isPickerOpen, openPicker } from '../../test/combobox';
import { pointerTap } from '../../test/pointer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { TargetFormDialog } from './TargetFormDialog';
import { useNotify } from '../../state/notify';
import type { TargetDetail } from '../../lib/types';

/**
 * 新增 / 编辑系统弹窗的版式与字段口径（交付方 2026-10-18：类型只留网页·终端·数据库，字段默认和 Chrome / Edge 一样；
 * 2026-10-19：系统要能改名称与全部字段，编辑复用这张表，初值取自 target_detail）。
 * 正反两向都锁：正向钉原型字面文案，反向钉"被撤掉的那几栏不许悄悄长回来"。
 * 相似地址检查是需求 §8 的防重复入口，原型没画但必须留着，也在这里锁一条。
 */

const mocks = vi.hoisted(() => ({
  createTarget: vi.fn(),
  updateTarget: vi.fn(),
  targetDetail: vi.fn(),
  listGroups: vi.fn(),
  createGroup: vi.fn(),
  renameGroup: vi.fn(),
  deleteGroup: vi.fn(),
  similarTargets: vi.fn(),
}));

vi.mock('../../lib/api', () => ({
  api: {
    createTarget: (input: unknown) => mocks.createTarget(input),
    updateTarget: (targetId: string, input: unknown) => mocks.updateTarget(targetId, input),
    targetDetail: (targetId: string) => mocks.targetDetail(targetId),
    listGroups: () => mocks.listGroups(),
    createGroup: (name: string, parentId?: string | null) => mocks.createGroup(name, parentId),
    renameGroup: (groupId: string, name: string) => mocks.renameGroup(groupId, name),
    deleteGroup: (groupId: string) => mocks.deleteGroup(groupId),
    similarTargets: (address: string) => mocks.similarTargets(address),
  },
  ApiError: class ApiError extends Error {},
  isTauri: () => false,
}));

function renderWithClient(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** 编辑形态的初值来源（target_detail）。蒙电OA 这条：地址带路径，所以 url != allowedOrigin。 */
function detail(over: Partial<TargetDetail> = {}): TargetDetail {
  return {
    target: {
      id: 't-9',
      targetType: 'web',
      displayName: '蒙电OA',
      groupId: 'g1',
      status: 'active',
      createdAt: '2026-10-01T02:00:00Z',
      updatedAt: '2026-10-11T02:00:00Z',
      credentialCount: 2,
    },
    meta: {
      url: 'https://oa.example.cn/login',
      allowedOrigin: 'https://oa.example.cn',
      host: 'oa.example.cn',
      port: '',
      databaseName: '',
      tenant: '租户A',
      vendor: '',
      protocol: 'https',
      extra: {},
    },
    items: [],
    insecureProtocol: false,
    fillAvailable: true,
    ...over,
  };
}

beforeEach(() => {
  useNotify.setState({ items: [] });
  mocks.createTarget.mockReset().mockResolvedValue({ id: 't-new', displayName: '蒙电OA' });
  mocks.updateTarget.mockReset().mockResolvedValue({ id: 't-9', displayName: '蒙电OA' });
  mocks.targetDetail.mockReset().mockResolvedValue(detail());
  mocks.listGroups.mockReset().mockResolvedValue([{ id: 'g1', name: '办公系统', targetCount: 3 }]);
  mocks.createGroup.mockReset().mockResolvedValue('g-new');
  mocks.renameGroup.mockReset().mockResolvedValue(undefined);
  mocks.deleteGroup.mockReset().mockResolvedValue(undefined);
  mocks.similarTargets.mockReset().mockResolvedValue([]);
});

function lastNotify() {
  return useNotify.getState().items.slice(-1)[0];
}

/** Radix Select 的选项只在展开后进 DOM，所以这里必须真展开再读（helper 里读完即收起）。 */
const options = (label: string): string[] => selectOptions(label);

async function fill(name: string, type: string, addressLabel: string, address: string) {
  fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: name } });
  if (type !== 'web') await chooseOption('系统类型', TARGET_TYPE_LABELS[type as KnownTargetType] ?? type);
  fireEvent.change(screen.getByLabelText(addressLabel), { target: { value: address } });
}

describe('TargetFormDialog 版式（原型 948-1004）', () => {
  it('标题与按钮逐字照原型：新增系统 / 取消 / 保存系统', () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: '新增系统' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存系统' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument();
  });

  it('系统类型五档按 CREATABLE 顺序排，仍未提供的那三类不出现在新建下拉里', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    /* 展开一次读全表再逐项比对，而不是 queryByRole('option') 查不到就算过：
     * Radix 的选项在收起时根本不在 DOM 里，那种写法会变成永远为真的空转。
     * 也只展开一次——每枚档位各开合一轮会把挂载/卸载叠起来拖慢 teardown。 */
    const types = await options('系统类型');
    // 应用 / 其他 是 2026-12-08 加回来的两档（库里这两值从出厂 CHECK 起就在）
    expect(types).toEqual(['网页', '终端', '数据库', '应用', '其他']);
    for (const gone of ['网络设备', '云平台', '文件传输']) {
      expect(types, `${gone} 仍未放进新建下拉`).not.toContain(gone);
    }
  });

  it('选「应用」→ 那一栏叫「应用地址」，且路径不派生成主机', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await chooseOption('系统类型', '应用');

    const field = screen.getByLabelText('应用地址');
    expect(field).toBeInTheDocument();
    expect(field.getAttribute('placeholder')).toContain('/Applications/');
    // 旧的登录地址那一栏不该同时出现（文案是逐档联动的，不是全局改名）
    expect(screen.queryByLabelText('登录地址 (URL)')).toBeNull();

    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: 'DBeaver' } });
    fireEvent.change(field, { target: { value: '/Applications/DBeaver.app' } });
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));

    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    const input = mocks.createTarget.mock.calls[0][0] as Record<string, unknown>;
    expect(input.targetType).toBe('application');
    expect(input.url).toBe('/Applications/DBeaver.app');
    // 落进 fromAuthority 的话这里会变成 host='/Applications/DBeaver.app'，后端会把路径当主机复制
    expect(input.host).toBe('');
    expect(input.allowedOrigin).toBe('');
  });

  it('「应用」留空也能保存（交付方点名可不填）', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await chooseOption('系统类型', '应用');
    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '某个应用' } });
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));

    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(mocks.createTarget.mock.calls[0][0].url).toBe('');
    expect(lastNotify()?.text ?? '').not.toContain('请填写应用地址');
  });

  it('选「其他」→ 地址栏与 Origin 栏整块不出现，只填名称就能建', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await chooseOption('系统类型', '其他');

    for (const gone of ['应用地址', '登录地址 (URL)', '连接地址 (IP:Port)', '连接字符串', '允许填充 Origin']) {
      expect(screen.queryByLabelText(gone), `「其他」档不该出现${gone}`).toBeNull();
    }
    // 分组栏还在：交付方要的是 名称 + 分组 + 类型 三项
    expect(screen.getByRole('combobox', { name: '分组' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '一台共享打印机' } });
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));

    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    const input = mocks.createTarget.mock.calls[0][0] as Record<string, unknown>;
    expect(input.targetType).toBe('generic_secret');
    // 提交体仍是完整的 11 个键（Rust CreateTargetInput 是 deny_unknown_fields，少一键就是运行时错误）
    expect(Object.keys(input)).toHaveLength(11);
    expect(input.url).toBe('');
  });

  it('编辑一条应用记录时，本机路径回显在「应用地址」里', async () => {
    mocks.targetDetail.mockResolvedValue(
      detail({
        target: { ...detail().target, targetType: 'application', displayName: 'DBeaver' },
        meta: { ...detail().meta, url: '/Applications/DBeaver.app', host: '', port: '', protocol: '', allowedOrigin: '' },
      }),
    );
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(screen.getByLabelText('应用地址')).toHaveValue('/Applications/DBeaver.app');
    // 类型初值落不进下拉的话，一保存就把应用改成了网页
    expect(selectValue('系统类型')).toBe('应用');
  });

  it('分组候选来自后端真实分组、第一项是未分组，且这一栏能打字筛选（原型那三项是写死的示例）', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    // 分组是异步查回来的：轮询到浮层里出现那条真实分组为止，而不是只等"请求发过"
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));
    expect(mocks.listGroups).toHaveBeenCalled();
    closePicker('分组');

    // 「办公」既命中已有的「办公系统」，又是一条不存在的组名 → 两档并存，由用户挑
    typeInto('分组', '办公');
    expect(pickerOptions('分组')).toEqual(['办公系统', '新建分组「办公」']);
    // 打字只是筛选：Tab 离开既不选中也不建组，输入框还原成已选的那一档
    pressIn('分组', 'Tab');
    expect(pickerValue('分组')).toBe('未分组');
    expect(mocks.createGroup).not.toHaveBeenCalled();
  });

  it('键入的新组名按 Enter 即建组并挂上：建组是异步的，选中那一刻必须拿到 id', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));

    typeInto('分组', '研发环境');
    pressIn('分组', 'Enter');
    await waitFor(() => expect(mocks.createGroup).toHaveBeenCalledWith('研发环境', null));
    // 新组名当场回显，不等 list_groups 重取回来
    await waitFor(() => expect(pickerValue('分组')).toBe('研发环境'));

    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '蒙电OA' } });
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'https://oa.example.cn' } });
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(mocks.createTarget.mock.calls[0][0].groupId).toBe('g-new');
  });

  it('与已有分组同名的输入复用那一档，不再 INSERT 第二条重名组', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));

    // 精确同名（大小写不敏感）时连"新建"那一档都不该出现
    typeInto('分组', '办公系统');
    expect(pickerOptions('分组')).toEqual(['办公系统']);

    pressIn('分组', 'Enter');
    await waitFor(() => expect(pickerValue('分组')).toBe('办公系统'));
    expect(mocks.createGroup).not.toHaveBeenCalled();
    closePicker('分组');
  });

  it('分组的改名与删除挂在候选行上，删除前把会被移走的系统数量说清', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));

    pointerTap(screen.getByRole('button', { name: '重命名分组「办公系统」' }));
    const draft = screen.getByLabelText('办公系统 的新名称');
    fireEvent.change(draft, { target: { value: '协同办公' } });
    pointerTap(screen.getByRole('button', { name: '确认改名' }));
    await waitFor(() => expect(mocks.renameGroup).toHaveBeenCalledWith('g1', '协同办公'));

    pointerTap(screen.getByRole('button', { name: '删除分组「办公系统」' }));
    // targetCount=3 是台账里未软删的那些；回收站里引用它的也算进去，所以文案分开说
    expect(screen.getByText(/台账中的 3 个系统，以及回收站里引用它的系统/)).toBeInTheDocument();
    expect(mocks.deleteGroup).not.toHaveBeenCalled();
    pointerTap(screen.getByRole('button', { name: '确认删除分组' }));
    await waitFor(() => expect(mocks.deleteGroup).toHaveBeenCalledWith('g1'));
  });

  it('分组浮层里按 Enter 不会顺手把整张表单提交掉', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));

    typeInto('分组', '办公系');
    pressIn('分组', 'Enter');
    await waitFor(() => expect(pickerValue('分组')).toBe('办公系统'));
    expect(mocks.createTarget).not.toHaveBeenCalled();
  });

  it('分组浮层展开时宿主弹窗不被 aria-hidden（Radix Select 那条未解决缺陷不在这一栏复现）', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(pickerOptions('分组')).toEqual(['未分组', '办公系统']));

    expect(screen.getByRole('dialog', { name: '新增系统' })).not.toHaveAttribute('aria-hidden');
    // 浮层还开着，字段本身也还读得到
    expect(isPickerOpen('分组')).toBe(true);
  });

  it('一栏地址随类型换 label 与占位，逐字照原型 1352-1361', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText('登录地址 (URL)')).toHaveAttribute('placeholder', 'https://oa.example.cn');
    await chooseOption('系统类型', '终端');
    expect(screen.getByLabelText('连接地址 (IP:Port)')).toHaveAttribute('placeholder', '例如: 192.168.1.100:22');
    await chooseOption('系统类型', '数据库');
    expect(screen.getByLabelText('连接字符串')).toHaveAttribute('placeholder', 'jdbc:mysql://127.0.0.1:3306/db');
  });

  it('Chrome/Edge 之外的那几栏不再出现，旧的叫法也不留着', () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    // 「允许填充 Origin」是详情抽屉撤掉后唯一的可见入口，必须留着（另见下面的专门用例）
    expect(screen.getByLabelText('允许填充 Origin')).toBeInTheDocument();
    for (const gone of [
      '允许自动填充的精确 Origin（可选）',
      '端口（可选）',
      '协议（可选，如 ssh/sftp）',
      '租户/项目（可选）',
      '厂商/型号（可选）',
      '数据库/实例（可选）',
      '目标类型',
      '目标 / 系统名称',
      '主机 / 地址',
    ]) {
      expect(screen.queryByLabelText(gone)).toBeNull();
    }
    expect(screen.queryByText(/不作为唯一键/)).toBeNull();
  });
});

describe('TargetFormDialog 提交', () => {
  it('终端类只填 IP:Port 也把主机与端口拆给后端，连接终端不断链', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await fill('机房终端B', 'terminal', '连接地址 (IP:Port)', '10.0.0.9:22');
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({
      displayName: '机房终端B',
      targetType: 'terminal',
      host: '10.0.0.9',
      port: '22',
      protocol: 'ssh',
    });
  });

  it('名称或地址缺一律不发请求，并说明缺的是哪一栏', () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    expect(mocks.createTarget).not.toHaveBeenCalled();
    expect(lastNotify()).toMatchObject({ kind: 'warning', text: '请填写系统名称。' });

    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '蒙电OA' } });
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    expect(mocks.createTarget).not.toHaveBeenCalled();
    expect(lastNotify()).toMatchObject({ kind: 'warning', text: '请填写登录地址 (URL)。没有地址无法打开或填充。' });
  });

  it('地址填够三位才做相似检查，命中时提示改为在已有系统下加账号', async () => {
    mocks.similarTargets.mockResolvedValue([{ id: 't1', displayName: '蒙电OA', targetType: 'web', credentialCount: 2 }]);
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'https://oa.example.cn' } });
    expect(await screen.findByText(/发现 1 个地址相近的已有系统/)).toBeInTheDocument();
    expect(screen.getByText('蒙电OA · 网页 · 已有 2 个账号')).toBeInTheDocument();
    await waitFor(() => expect(mocks.similarTargets).toHaveBeenCalledWith('https://oa.example.cn'));
  });

  it('成功后把新建系统的 id 交回调用方，由页面选中它', async () => {
    const onSaved = vi.fn();
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={onSaved} />);
    await fill('蒙电OA', 'web', '登录地址 (URL)', 'https://oa.example.cn');
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('t-new'));
  });
});

describe('TargetFormDialog 与后端命令的字段契约', () => {
  it('数据库连接串拆出主机、端口、库名，被界面撤掉的栏位发空串而不是缺键', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await fill('报表库C', 'database', '连接字符串', 'jdbc:mysql://127.0.0.1:3306/orcl');
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toEqual({
      displayName: '报表库C',
      targetType: 'database',
      url: 'jdbc:mysql://127.0.0.1:3306/orcl',
      allowedOrigin: '',
      host: '127.0.0.1',
      port: '3306',
      databaseName: 'orcl',
      tenant: '',
      vendor: '',
      protocol: 'mysql',
      groupId: null,
    });
  });

  it('网页类带路径的深链派生出精确 Origin：填充按 origin 逐字比对，留空等于这条链是死的', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await fill('蒙电OA', 'web', '登录地址 (URL)', 'https://oa.example.cn/login');
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({ allowedOrigin: 'https://oa.example.cn', host: 'oa.example.cn' });
  });

  it('解析结果实时回显，端口写错在界面上就能看见', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    await fill('机房终端B', 'terminal', '连接地址 (IP:Port)', '10.0.0.9:22');
    expect(screen.getByText(/主机 10\.0\.0\.9 · 端口 22 · 协议 ssh/)).toBeInTheDocument();
  });
});

function lastPayload() {
  return mocks.createTarget.mock.calls[0][0] as Record<string, unknown>;
}

function lastUpdate(): [string, Record<string, unknown>] {
  const call = mocks.updateTarget.mock.calls[0];
  return [call[0] as string, call[1] as Record<string, unknown>];
}

describe('TargetFormDialog 编辑形态（交付方 2026-10-19：系统要能改名称与全部字段）', () => {
  it('初值取自 target_detail：名称、类型、分组与那一栏地址都回显，按钮叫「保存修改」', async () => {
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(screen.getByRole('dialog', { name: '编辑系统' })).toBeInTheDocument();
    expect(mocks.targetDetail).toHaveBeenCalledWith('t-9');
    expect(screen.getByLabelText('系统名称')).toHaveValue('蒙电OA');
    expect(screen.getByLabelText('登录地址 (URL)')).toHaveValue('https://oa.example.cn/login');
    expect(selectValue('系统类型')).toBe('网页');
    // 分组那一档要等 list_groups 回来才认得出名字：在那之前这条只能显示占位文字
    await waitFor(() => expect(pickerValue('分组')).toBe('办公系统'));
    // 新建走的那条路径在编辑形态里一次都不该被碰
    expect(mocks.createTarget).not.toHaveBeenCalled();
  });

  it('一个字没改也保存得回去：分栏按原地址重新派生，tenant/vendor 带后端原值而不是被清成空串', async () => {
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(mocks.updateTarget).toHaveBeenCalledTimes(1));
    expect(lastUpdate()[0]).toBe('t-9');
    expect(lastUpdate()[1]).toEqual({
      displayName: '蒙电OA',
      targetType: 'web',
      url: 'https://oa.example.cn/login',
      allowedOrigin: 'https://oa.example.cn',
      host: 'oa.example.cn',
      port: '',
      databaseName: '',
      tenant: '租户A',
      vendor: '',
      protocol: 'https',
      groupId: 'g1',
    });
  });

  it('改了名称与地址就按新值派生分栏，Origin 跟着地址走', async () => {
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '蒙电OA（新）' } });
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'http://oa.internal.cn' } });
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));

    await waitFor(() => expect(mocks.updateTarget).toHaveBeenCalledTimes(1));
    expect(lastUpdate()[1]).toMatchObject({
      displayName: '蒙电OA（新）',
      url: 'http://oa.internal.cn',
      allowedOrigin: 'http://oa.internal.cn',
      host: 'oa.internal.cn',
      protocol: 'http',
    });
  });

  it('导入来的系统只有分列的 host/port 时按类型拼回那一栏：打开是空地址，等于一保存就抹掉主机', async () => {
    mocks.targetDetail.mockResolvedValue(
      detail({
        target: { ...detail().target, targetType: 'terminal', displayName: '机房终端B' },
        meta: { ...detail().meta, url: '', host: '10.0.0.9', port: '22', protocol: 'ssh', allowedOrigin: '', tenant: '' },
      }),
    );
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(screen.getByLabelText('连接地址 (IP:Port)')).toHaveValue('10.0.0.9:22');
    expect(selectValue('系统类型')).toBe('终端');
    expect(screen.getByText(/主机 10\.0\.0\.9 · 端口 22 · 协议 ssh/)).toBeInTheDocument();
  });

  it('编辑的那条若不是三档类型，下拉保留它的原值：否则初值落不进下拉，一保存就把类型改成了网页', async () => {
    mocks.targetDetail.mockResolvedValue(detail({ target: { ...detail().target, targetType: 'network_device' } }));
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    // 基数是新建那五档，编辑这条的原值（网络设备）排在最前
    expect(await options('系统类型')).toEqual(['网络设备', '网页', '终端', '数据库', '应用', '其他']);
    expect(selectValue('系统类型')).toBe('网络设备');
  });

  it('分组列表认不出后端那条分组时保住原值：否则一保存就把系统移出了它原本的分组', async () => {
    mocks.listGroups.mockResolvedValue([]);
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(pickerValue('分组')).toBe('当前分组（后端原值）');
    openPicker('分组');
    const groups = screen.getAllByRole('option').map((o) => (o.textContent ?? '').trim());
    // 这一档后端本就查不到，改名/删除只会给用户一次必然失败的操作——必须在浮层还开着的时候查
    expect(screen.queryByRole('button', { name: '重命名分组「当前分组（后端原值）」' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除分组「当前分组（后端原值）」' })).toBeNull();
    closePicker('分组');
    expect(groups).toEqual(['未分组', '当前分组（后端原值）']);

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(mocks.updateTarget).toHaveBeenCalledTimes(1));
    expect(lastUpdate()[1].groupId).toBe('g1');
  });

  it('相似检查不把正在编辑的这条算成重复', async () => {
    mocks.similarTargets.mockResolvedValue([
      { id: 't-9', displayName: '蒙电OA', targetType: 'web', credentialCount: 2 },
    ]);
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(await screen.findByText('未发现地址相近的已有系统。')).toBeInTheDocument();
    expect(screen.queryByText(/个地址相近的已有系统/)).toBeNull();
  });

  it('保存成功把 id 交回调用方，播报说的是"已保存"而不是"已创建"', async () => {
    const onSaved = vi.fn();
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={onSaved} />);
    await screen.findByLabelText('系统名称');

    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('t-9'));
    expect(lastNotify()?.text).toBe('已保存系统：蒙电OA');
  });

  it('后端初值读不到时不给表单：这时候点保存等于把地址栏清空', async () => {
    mocks.targetDetail.mockRejectedValue(new Error('目标不存在'));
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull();
    // 表单根本没建：拿不到原值时连"看起来能填"的输入框都不给
    expect(screen.queryByLabelText('系统名称')).toBeNull();

    // 弹窗自己那颗关闭钮与页脚那颗都做同一件事：退出这条编辑，不提交任何东西
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0]);
    expect(mocks.updateTarget).not.toHaveBeenCalled();
  });
});

describe('TargetFormDialog 允许填充 Origin（详情抽屉撤掉后的唯一入口）', () => {
  it('派生预览始终可见：地址空、非网页类型都能看出后端会拿到什么', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByText(/按地址派生：/)).toBeInTheDocument();
    expect(screen.getByText(/按地址派生：/)).toHaveTextContent('按地址派生：（当前类型不派生 Origin）');
    await chooseOption('系统类型', '终端');
    expect(screen.getByText(/按地址派生：/)).toHaveTextContent('按地址派生：（当前类型不派生 Origin）');
    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('');
  });

  it('未手填时输入框与派生预览一起跟随地址', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'https://oa.example.cn/login' } });
    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('https://oa.example.cn');
    expect(screen.getByText(/按地址派生：/)).toHaveTextContent('按地址派生：https://oa.example.cn');

    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'http://oa.internal.cn:8080/x' } });
    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('http://oa.internal.cn:8080');
    expect(screen.getByText(/按地址派生：/)).toHaveTextContent('按地址派生：http://oa.internal.cn:8080');
  });

  it('手填过后改地址也不被派生值覆盖，并提示与派生值不一致', async () => {
    renderWithClient(<TargetFormDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('系统名称'), { target: { value: '蒙电OA' } });
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'https://oa.example.cn/login' } });
    fireEvent.change(screen.getByLabelText('允许填充 Origin'), { target: { value: 'https://sso.example.cn' } });
    fireEvent.change(screen.getByLabelText('登录地址 (URL)'), { target: { value: 'http://oa.internal.cn' } });

    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('https://sso.example.cn');
    expect(screen.getByText(/当前值与地址派生值不一致/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存系统' }));
    await waitFor(() => expect(mocks.createTarget).toHaveBeenCalledTimes(1));
    expect(lastPayload()).toMatchObject({ allowedOrigin: 'https://sso.example.cn' });
  });

  it('导入来的空 Origin：地址一个字没改，打开编辑直接保存即自愈', async () => {
    mocks.targetDetail.mockResolvedValue(detail({ meta: { ...detail().meta, allowedOrigin: '' } }));
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('https://oa.example.cn');
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(mocks.updateTarget).toHaveBeenCalledTimes(1));
    expect(lastUpdate()[1].allowedOrigin).toBe('https://oa.example.cn');
  });

  it('F15：导入方刻意指定、与地址 origin 不同的精确 Origin，地址没改时原样带回', async () => {
    mocks.targetDetail.mockResolvedValue(detail({ meta: { ...detail().meta, allowedOrigin: 'https://sso.example.cn' } }));
    renderWithClient(<TargetFormDialog open targetId="t-9" onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByLabelText('系统名称');

    expect(screen.getByLabelText('允许填充 Origin')).toHaveValue('https://sso.example.cn');
    expect(screen.getByText(/当前值与地址派生值不一致/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
    await waitFor(() => expect(mocks.updateTarget).toHaveBeenCalledTimes(1));
    expect(lastUpdate()[1].allowedOrigin).toBe('https://sso.example.cn');
  });
});
