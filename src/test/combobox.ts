import { fireEvent, screen } from '@testing-library/react';
import { pointerTap } from './pointer';

/**
 * 与 `GroupPicker`（可打字选择器）交互的测试助手。
 *
 * 与 test/select.ts 的分工：那一套服务 Radix Select——触发钮是 `<button>`、选项收起时不在 DOM 里、
 * 选中发生在 pointerup，所以只能"先展开再读"。GroupPicker 的控件是真 `<input>`，
 * 打字用 `fireEvent.change` 直接喂，选项是自己的 `<li role="option">`（点击落在 click 上），
 * 因此这里不再需要 pointer 那一套展开时序，但为了和 Radix 的 outside-press 判定一致，
 * 展开与点选仍走 pointerTap 派发整套序列。
 */

/** 控件本体是带 `<label htmlFor>` 的真 `<input role=combobox>`，所以按"角色 + 可及名"定位最稳。
 *  test/select.ts 那套不能这么查（Radix 的触发钮是 `<button>`，label 给不了它可及名），这一套可以。 */
function control(label: string): HTMLInputElement {
  return screen.getByRole('combobox', { name: label }) as HTMLInputElement;
}

/** 展开浮层（幂等：已展开就不再点，否则等于把它收起）。 */
export function openPicker(label: string): void {
  const input = control(label);
  if (input.getAttribute('aria-expanded') !== 'true') pointerTap(input);
}

/** 输入框当前的文字 = 选中项的标签（或用户正在打的筛选串）。 */
export function pickerValue(label: string): string {
  return control(label).value;
}

export function typeInto(label: string, text: string): void {
  fireEvent.change(control(label), { target: { value: text } });
}

/** 展开后读全部候选行的文案。异步候选要用 waitFor 轮询这一条。
 *  读 `data-picker-label` 而不是整行 textContent：组名后面还跟着系统数与动作钮，
 *  整行文字会把「办公系统 3」这种拼串当成候选名，断言就只是在跟着实现走。 */
export function pickerOptions(label: string): string[] {
  openPicker(label);
  return screen.getAllByRole('option').map((o) => {
    const named = o.querySelector('[data-picker-label]');
    return (named?.textContent ?? o.getAttribute('aria-label') ?? o.textContent ?? '').trim();
  });
}

export function pickOption(label: string, name: string | RegExp): void {
  openPicker(label);
  pointerTap(screen.getByRole('option', { name }));
}

export function pressIn(label: string, key: string): void {
  fireEvent.keyDown(control(label), { key });
}

/** 浮层当前是否展开。 */
export function isPickerOpen(label: string): boolean {
  return control(label).getAttribute('aria-expanded') === 'true';
}

/** 收起浮层：Escape 打在输入框上，由 Radix 的 DismissableLayer 收（它是最高层，宿主弹窗不会被一起关掉）。 */
export function closePicker(label: string): void {
  pressIn(label, 'Escape');
}
