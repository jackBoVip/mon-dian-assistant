import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { FieldFrame } from './field-primitives';
import { Icon } from './Icon';
import { cn } from '../../lib/utils';

/**
 * 可打字的单选选择器（combobox）。用在「分组」这类**既有候选、又允许当场新建**的字段上。
 *
 * 为什么不是 Radix Select：Select 是纯选择控件，结构上就不能键入，而本应用的分组在正常库里
 * 往往一个都没有（`vault_groups` 无种子数据），只剩「未分组」一档，等于没有可用字段。
 * 为什么不是 Radix Combobox：radix-ui 1.8.1 没有导出它（实测 `node_modules/@radix-ui/` 无 react-combobox）。
 * 所以这里用 Popover 手拼——选项语义（listbox/option）与键盘是自己实现的，
 * 收起/Esc/点外关闭交给 Radix 的 DismissableLayer。
 *
 * 样式全部复用既有条款（`.field-line` / `.input` / `.select-icon` / `.dropdown-menu` /
 * `.dropdown-item` / `.action-icon-btn` / `popover-panel select-content`），global.css 一行未动。
 */

export interface GroupPickerOption {
  id: string;
  name: string;
  /** 台账里（未软删）挂在该分组下的系统数，用于在删除确认里说清会被移走多少条。 */
  targetCount: number;
  /**  false 时这一档只能选中、不能改名或删除：调用方自己合成的一档（后端列表里查不到原值）
   *  拿去改删只会撞 `NotFound`，摆两颗钮等于邀请一次失败操作。 */
  manageable?: boolean;
}

type Row =
  | { kind: 'top'; label: string }
  | { kind: 'group'; option: GroupPickerOption }
  | { kind: 'create'; name: string };

export interface GroupPickerProps {
  label: string;
  /** 当前选中 id；空串 = 首档（`topOptionLabel`）。 */
  value: string;
  groups: GroupPickerOption[];
  /** 首档文字：表单里叫「未分组」，筛选栏里叫「全部分组」——同一个空值，两种语义。 */
  topOptionLabel: string;
  /** 选中值不在候选表里时的回显（分组的原名读不回来时保住可见性，别让字段空着）。 */
  displayFallback?: string;
  onChange: (groupId: string) => void;
  /** 缺省即只读选择：不渲染新建档，也不渲染改名/删除动作。 */
  onCreate?: (name: string) => Promise<string>;
  onRename?: (groupId: string, name: string) => Promise<void>;
  onDelete?: (groupId: string) => Promise<void>;
  placeholder?: string;
  id?: string;
  className?: string;
}

export function GroupPicker({
  label,
  value,
  groups,
  topOptionLabel,
  displayFallback,
  onChange,
  onCreate,
  onRename,
  onDelete,
  placeholder = '输入筛选，或键入新名称',
  id,
  className,
}: GroupPickerProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const listId = `${inputId}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  /**
   * 回显的文字 ≠ 筛选词。展开时输入框里是「当前选中项的名字」，若不分开，一打开就等于已经
   * 拿这个名字筛过一遍——真实后果是候选表只剩一条「新建分组「未分组」」，看着像选择器坏了。
   * 只有用户真的动过键盘才算在筛选。
   */
  const [filtering, setFiltering] = useState(false);
  const [hi, setHi] = useState(0);
  const [pending, setPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const selectedLabel =
    value === '' ? topOptionLabel : (groups.find((g) => g.id === value)?.name ?? displayFallback ?? '');

  // 收起状态回显选中项。分组是异步查回来的，到位之前初值只有 id、认不出名字，
  // 不跟着 selectedLabel 走就会一直空着。
  useEffect(() => {
    if (!open) setText(selectedLabel);
  }, [open, selectedLabel]);

  const typed = filtering ? text.trim() : '';
  const term = typed.toLowerCase();
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    // 没在打字时摆首档（未分组 / 全部分组）；已经在筛时不摆，那时无档是筛选结果的一部分
    if (!term) out.push({ kind: 'top', label: topOptionLabel });
    for (const option of groups) {
      if (!term || option.name.toLowerCase().includes(term)) out.push({ kind: 'group', option });
    }
    const exact = groups.some((g) => g.name.trim().toLowerCase() === term);
    if (onCreate && typed && !exact) out.push({ kind: 'create', name: typed });
    return out;
  }, [groups, term, typed, topOptionLabel, onCreate]);

  const active = Math.min(hi, rows.length - 1);
  const draftBlank = !draft.trim();
  const draftTaken = groups.some((g) => g.id !== editingId && g.name.trim().toLowerCase() === draft.trim().toLowerCase());

  function close(refocus: boolean) {
    setOpen(false);
    setFiltering(false);
    setEditingId(null);
    setConfirmId(null);
    if (refocus) inputRef.current?.focus();
  }

  async function createAndSelect(name: string) {
    if (!onCreate || pending) return;
    setPending(true);
    try {
      const created = await onCreate(name);
      onChange(created);
      close(true);
    } catch {
      // 失败由调用方播报；留在原地（浮层与已打的字都不丢）让人改名重试
    } finally {
      setPending(false);
    }
  }

  async function commitRename(groupId: string) {
    if (!onRename || pending || draftBlank || draftTaken) return;
    setPending(true);
    try {
      await onRename(groupId, draft.trim());
      setEditingId(null);
    } catch {
      // 同上：留在编辑态
    } finally {
      setPending(false);
    }
  }

  async function confirmDelete(groupId: string) {
    if (!onDelete || pending) return;
    setPending(true);
    try {
      await onDelete(groupId);
      setConfirmId(null);
    } catch {
      // 留在确认态，失败原因由调用方播报
    } finally {
      setPending(false);
    }
  }

  function pick(row: Row) {
    if (pending || editingId || confirmId) return;
    if (row.kind === 'top') {
      onChange('');
      close(true);
      return;
    }
    if (row.kind === 'group') {
      onChange(row.option.id);
      close(true);
      return;
    }
    void createAndSelect(row.name);
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setHi(0);
        return;
      }
      const size = rows.length;
      if (size === 0) return;
      const cur = Math.min(hi, size - 1);
      setHi(e.key === 'ArrowDown' ? (cur + 1) % size : (cur - 1 + size) % size);
      return;
    }
    // Escape 不在这里拦：DismissableLayer 1.2.1 只对最高层派发 Esc（源码 isHighestLayer），
    // 浮层自己吃掉这一次，宿主弹窗不会被一起关掉。
    if (e.key === 'Tab') {
      // 打字只是筛选，离开即还原，绝不静默建组
      if (open) close(false);
      return;
    }
    if (e.key === 'Enter') {
      // 不拦就会顺着 <form> 触发「保存系统」
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setHi(0);
        return;
      }
      const row = rows[active];
      if (row) pick(row);
    }
  }

  const showCreateHint = groups.length === 0 && !!onCreate;

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close(false))}
      modal={false}
    >
      <FieldFrame>
        <label htmlFor={inputId}>{label}</label>
        {/* Anchor 包原生 div 而不是 FieldFrame：asChild 要把 ref 转发到真实节点上，
            函数组件外壳接不住。包这层不会多出DOM，`.field > .field-line` 照样命中。 */}
        <PopoverPrimitive.Anchor asChild>
          <div
            ref={anchorRef}
            className={cn('field-line', className)}
            onClick={() => {
              if (!open) {
                setOpen(true);
                setHi(0);
                setFiltering(false);
                // 整串选中：接着打字即替换掉回显的选中项，不必先手动删
                inputRef.current?.select();
              }
              inputRef.current?.focus();
            }}
          >
            <input
              ref={inputRef}
              id={inputId}
              className="input input-trailing"
              type="text"
              value={text}
              placeholder={placeholder}
              readOnly={pending}
              autoComplete="off"
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={open && rows.length > 0 ? `${listId}-${active}` : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setFiltering(true);
                setHi(0);
                setEditingId(null);
                setConfirmId(null);
                if (!open) setOpen(true);
              }}
              onKeyDown={onKeyDown}
            />
            {/* 尾部控件那一档用的是字段层的现成词汇（PasswordField 的显示/隐藏那颗同源）：
                `.field-trailing` 定位 + `.input-trailing` 给文字留白，长组名才不会钻到箭头底下。 */}
            <span className="field-trailing text-ink-muted" aria-hidden>
              <Icon name="chevronDown" size={14} />
            </span>
          </div>
        </PopoverPrimitive.Anchor>
      </FieldFrame>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content className="dropdown-menu popover-panel select-content"
          id={listId}
          sideOffset={4}
          align="start"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            // 点在自家字段上不算"点外"：否则 pointerdown 先收起、click 再展开，
            // 用户打的那串筛选字会被这次假收起清掉
            const target = e.target as HTMLElement | null;
            if (target && anchorRef.current?.contains(target)) e.preventDefault();
          }}
        >
          {rows.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-ink-muted">没有匹配的分组。</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0" role="listbox" aria-label={`${label}候选`}>
              {rows.map((row, index) => {
                const rowId = `${listId}-${index}`;
                const highlighted = index === active;
                if (row.kind !== 'group') {
                  return (
                    <li
                      key={rowId}
                      id={rowId}
                      role="option"
                      aria-selected={false}
                      aria-label={row.kind === 'create' ? `新建分组「${row.name}」` : row.label}
                      data-highlighted={highlighted ? '' : undefined}
                      className="dropdown-item"
                      onPointerEnter={() => setHi(index)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(row)}
                    >
                      {row.kind === 'create' ? (
                        <>
                          <Icon name="plus" />
                          <span className="min-w-0 flex-1" data-picker-label>
                            新建分组「{row.name}」
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="min-w-0 flex-1" data-picker-label>
                            {row.label}
                          </span>
                          {value === '' ? <Icon name="check" /> : null}
                        </>
                      )}
                    </li>
                  );
                }

                const { option } = row;

                if (editingId === option.id) {
                  return (
                    <li key={rowId} id={rowId} role="option" aria-selected={option.id === value} className="dropdown-item">
                      <input
                        className="input min-w-0 flex-1"
                        type="text"
                        value={draft}
                        aria-label={`${option.name} 的新名称`}
                        autoFocus
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            void commitRename(option.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditingId(null);
                          }
                        }}
                        onChange={(e) => setDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="action-icon-btn"
                        aria-label="确认改名"
                        title={draftBlank ? '分组名称不能为空' : draftTaken ? '已有同名分组' : '确认改名'}
                        disabled={pending || draftBlank || draftTaken}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          void commitRename(option.id);
                        }}
                      >
                        <Icon name="check" />
                      </button>
                      <button
                        type="button"
                        className="action-icon-btn"
                        aria-label="取消改名"
                        title="取消改名"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingId(null);
                        }}
                      >
                        <Icon name="close" />
                      </button>
                    </li>
                  );
                }

                if (confirmId === option.id) {
                  return (
                    <li key={rowId} id={rowId} role="option" aria-selected={option.id === value} className="dropdown-item">
                      <span className="flex min-w-0 flex-1 flex-col gap-1.5" onMouseDown={(e) => e.stopPropagation()}>
                        <span className="text-xs text-danger">
                          删除分组「{option.name}」？这一步不可逆：台账中的 {option.targetCount} 个系统，以及回收站里引用它的系统，都会移到未分组。
                        </span>
                        <span className="flex gap-1">
                          <button
                            type="button"
                            className="action-icon-btn"
                            aria-label="确认删除分组"
                            title="确认删除"
                            disabled={pending}
                            onClick={(e) => {
                              e.stopPropagation();
                              void confirmDelete(option.id);
                            }}
                          >
                            <Icon name="check" />
                          </button>
                          <button
                            type="button"
                            className="action-icon-btn"
                            aria-label="取消删除分组"
                            title="取消"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmId(null);
                            }}
                          >
                            <Icon name="close" />
                          </button>
                        </span>
                      </span>
                    </li>
                  );
                }

                return (
                  <li
                    key={rowId}
                    id={rowId}
                    role="option"
                    aria-selected={option.id === value}
                    /* 可及名只给组名：行尾还挂着数量与两颗动作钮，任其参与计算会让
                       getByRole('option', { name: '办公系统' }) 这种精确匹配查不到。 */
                    aria-label={option.name}
                    data-highlighted={highlighted ? '' : undefined}
                    className="dropdown-item"
                    onPointerEnter={() => setHi(index)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(row)}
                  >
                    <span className="min-w-0 flex-1 truncate" data-picker-label>
                      {option.name}
                    </span>
                    {option.targetCount > 0 ? (
                      <span className="text-xs text-ink-muted">{option.targetCount}</span>
                    ) : null}
                    {option.manageable !== false && (onRename || onDelete) ? (
                      <span className="flex items-center gap-1">
                        {onRename ? (
                          <button
                            type="button"
                            className="action-icon-btn"
                            aria-label={`重命名分组「${option.name}」`}
                            title="重命名分组"
                            disabled={pending}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmId(null);
                              setEditingId(option.id);
                              setDraft(option.name);
                            }}
                          >
                            <Icon name="edit" />
                          </button>
                        ) : null}
                        {onDelete ? (
                          <button
                            type="button"
                            className="action-icon-btn"
                            aria-label={`删除分组「${option.name}」`}
                            title={
                              option.targetCount > 0
                                ? `删除后，台账中的 ${option.targetCount} 个系统会移到未分组`
                                : '删除分组'
                            }
                            disabled={pending}
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingId(null);
                              setConfirmId(option.id);
                            }}
                          >
                            <Icon name="trash" />
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          {showCreateHint && rows.length > 0 ? (
            <p className="px-2 py-1.5 text-xs text-ink-muted">还没有分组，输入名称即可创建。</p>
          ) : null}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
