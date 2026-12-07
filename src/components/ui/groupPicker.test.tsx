import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GroupPicker, type GroupPickerOption } from './group-picker';
import {
  closePicker,
  isPickerOpen,
  openPicker,
  pickerOptions,
  pickerValue,
  pickOption,
  pressIn,
  typeInto,
} from '../../test/combobox';
import { pointerTap } from '../../test/pointer';

/**
 * `GroupPicker`（可打字选择器）自身的语义基准。业务接线（建组后回填 id、删除后清选择）在
 * TargetFormDialog.test.tsx 那一批里验，这一支只管控件契约：键盘四键、筛选与新建的边界、
 * 行内改名/删除，以及"回显文字不等于筛选词"那个最容易复发的问题。
 */

const GROUPS: GroupPickerOption[] = [
  { id: 'g1', name: '办公系统', targetCount: 3 },
  { id: 'g2', name: '研发环境', targetCount: 0 },
];

const onChange = vi.fn();
const onCreate = vi.fn();
const onRename = vi.fn();
const onDelete = vi.fn();

function setup(over: Partial<Record<string, unknown>> = {}) {
  return render(
    <GroupPicker
      label="分组"
      value=""
      groups={GROUPS}
      topOptionLabel="未分组"
      onChange={onChange}
      onCreate={onCreate}
      onRename={onRename}
      onDelete={onDelete}
      {...over}
    />,
  );
}

beforeEach(() => {
  onChange.mockReset();
  onCreate.mockReset().mockResolvedValue('g-new');
  onRename.mockReset().mockResolvedValue(undefined);
  onDelete.mockReset().mockResolvedValue(undefined);
});

describe('候选与回显', () => {
  it('可及名来自 label；收起时 aria-expanded=false，且回显首档而不是空着', () => {
    setup();
    const input = screen.getByRole('combobox', { name: '分组' });
    expect(input).toHaveAttribute('aria-expanded', 'false');
    // 收起时候选表根本没进 DOM，aria-controls 只在展开后指向它
    expect(input).not.toHaveAttribute('aria-controls');
    expect(pickerValue('分组')).toBe('未分组');
    expect(screen.queryByRole('listbox')).toBeNull();

    openPicker('分组');
    expect(screen.getByRole('combobox', { name: '分组' })).toHaveAttribute('aria-controls');
  });

  it('展开即列出首档与全部候选，aria-activedescendant 落在第一行', () => {
    setup();
    openPicker('分组');
    expect(pickerOptions('分组')).toEqual(['未分组', '办公系统', '研发环境']);
    const input = screen.getByRole('combobox', { name: '分组' });
    expect(input.getAttribute('aria-activedescendant')).toBe(`${input.getAttribute('aria-controls')}-0`);
  });

  it('选中项的名字不算筛选词：候选表不会塌成一条「新建分组「办公系统」」', () => {
    setup({ value: 'g1' });
    expect(pickerValue('分组')).toBe('办公系统');
    openPicker('分组');
    expect(pickerOptions('分组')).toEqual(['未分组', '办公系统', '研发环境']);
  });

  it('值在候选表里认不出时用 displayFallback 顶上，字段不许空着', () => {
    setup({ value: 'g-gone', displayFallback: '当前分组（后端原值）' });
    expect(pickerValue('分组')).toBe('当前分组（后端原值）');
  });
});

describe('键盘语义', () => {
  it('↑↓ 在候选间移动高亮，并同步 aria-activedescendant', () => {
    setup();
    openPicker('分组');
    const input = screen.getByRole('combobox', { name: '分组' });
    const listId = input.getAttribute('aria-controls');

    pressIn('分组', 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(`${listId}-1`);
    pressIn('分组', 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(`${listId}-2`);
    // 末档再往下回到首档：三行名单里"到底了"不该把人卡住
    pressIn('分组', 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(`${listId}-0`);
    pressIn('分组', 'ArrowUp');
    expect(input.getAttribute('aria-activedescendant')).toBe(`${listId}-2`);
  });

  it('Enter 交出高亮那一行：默认高亮首档，即交出空值', () => {
    setup({ value: 'g1' });
    openPicker('分组');
    pressIn('分组', 'Enter');
    expect(onChange).toHaveBeenCalledWith('');
    expect(isPickerOpen('分组')).toBe(false);
  });

  it('↓ 一档后 Enter 交出那条分组', () => {
    setup();
    openPicker('分组');
    pressIn('分组', 'ArrowDown');
    pressIn('分组', 'Enter');
    expect(onChange).toHaveBeenCalledWith('g1');
  });

  it('Esc 只收起浮层并还原文本，不改动已选中的值', () => {
    setup({ value: 'g1' });
    typeInto('分组', '研发');
    expect(isPickerOpen('分组')).toBe(true);
    closePicker('分组');
    expect(isPickerOpen('分组')).toBe(false);
    expect(pickerValue('分组')).toBe('办公系统');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Tab 离开 = 取消这次筛选：既不建组也不改动已选中的值', () => {
    setup();
    typeInto('分组', '全新的一组');
    pressIn('分组', 'Tab');
    expect(isPickerOpen('分组')).toBe(false);
    expect(onCreate).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(pickerValue('分组')).toBe('未分组');
  });
});

describe('打字新建', () => {
  it('打出的新名出现"新建分组「x」"那一档，选中即拿到后端返回的 id', async () => {
    setup();
    typeInto('分组', '财务系统');
    expect(pickerOptions('分组')).toEqual(['新建分组「财务系统」']);
    pickOption('分组', '新建分组「财务系统」');
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('财务系统'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('g-new'));
  });

  it('与已有分组精确同名（忽略大小写与首尾空格）时不再给新建档', () => {
    setup();
    typeInto('分组', ' 办公系统 ');
    expect(pickerOptions('分组')).toEqual(['办公系统']);
  });

  it('建组还没回来时输入框置只读：连按两次 Enter 不该建出两条同名组', async () => {
    let release: (id: string) => void = () => {};
    onCreate.mockReturnValue(
      new Promise<string>((resolve) => {
        release = resolve;
      }),
    );
    setup();
    typeInto('分组', '财务系统');
    pressIn('分组', 'Enter');
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('combobox', { name: '分组' })).toHaveAttribute('readonly');

    pressIn('分组', 'Enter');
    expect(onCreate).toHaveBeenCalledTimes(1);

    release('g-late');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('g-late'));
  });
});

describe('行内改名与删除', () => {
  it('只读形态（没有回调）不出现新建档，也不挂动作钮', () => {
    render(<GroupPicker label="分组筛选" value="" groups={GROUPS} topOptionLabel="全部分组" onChange={onChange} />);
    openPicker('分组筛选');
    expect(pickerOptions('分组筛选')).toEqual(['全部分组', '办公系统', '研发环境']);
    expect(screen.queryByRole('button', { name: /重命名分组/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /删除分组/ })).toBeNull();
  });

  it('manageable=false 的那一档只能选中，不给改名/删除', () => {
    setup({ groups: [{ id: 'gx', name: '后端原值', targetCount: 0, manageable: false }] });
    openPicker('分组');
    expect(screen.queryByRole('button', { name: '重命名分组「后端原值」' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除分组「后端原值」' })).toBeNull();
  });

  it('改名要先展开输入框，确认时才提交一次', async () => {
    setup();
    openPicker('分组');
    expect(onRename).not.toHaveBeenCalled();
    pointerTap(screen.getByRole('button', { name: '重命名分组「办公系统」' }));
    fireEvent.change(screen.getByLabelText('办公系统 的新名称'), { target: { value: '协同办公' } });
    pointerTap(screen.getByRole('button', { name: '确认改名' }));
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('g1', '协同办公'));
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it('改成已有的同名组时确认钮禁用并说明原因', () => {
    setup();
    openPicker('分组');
    pointerTap(screen.getByRole('button', { name: '重命名分组「办公系统」' }));
    const draft = screen.getByLabelText('办公系统 的新名称');
    fireEvent.change(draft, { target: { value: '研发环境' } });
    const ok = screen.getByRole('button', { name: '确认改名' });
    expect(ok).toBeDisabled();
    expect(ok).toHaveAttribute('title', '已有同名分组');
    expect(onRename).not.toHaveBeenCalled();
  });

  it('删除是两步：确认那一行把会被移走的系统数量说清，点确认才发命令', async () => {
    setup();
    openPicker('分组');
    pointerTap(screen.getByRole('button', { name: '删除分组「办公系统」' }));
    expect(screen.getByText(/台账中的 3 个系统，以及回收站里引用它的系统/)).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
    pointerTap(screen.getByRole('button', { name: '确认删除分组' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith('g1'));
  });

  it('取消删除后回到普通候选行，动作钮还在', () => {
    setup();
    openPicker('分组');
    pointerTap(screen.getByRole('button', { name: '删除分组「研发环境」' }));
    pointerTap(screen.getByRole('button', { name: '取消删除分组' }));
    expect(screen.queryByRole('button', { name: '确认删除分组' })).toBeNull();
    expect(screen.getByRole('button', { name: '删除分组「研发环境」' })).toBeInTheDocument();
  });

  it('动作钮的点击不会被算成"选中这一行"', () => {
    setup();
    openPicker('分组');
    pointerTap(screen.getByRole('button', { name: '重命名分组「办公系统」' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
