import { useEffect, useRef, type ReactNode } from "react";

// 共用线性图标，按钮本身提供可访问名称。
const paths = {
  plus: "M5 12h14M12 5v14",
  moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
  sun: "M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1 M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  eye: "M2 12Q12 -3 22 12Q12 27 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  hidden: "M3 3l18 18 M4 8l-2 4q7 9 14 6 M9 5q7-2 13 7l-2 3",
};
// 绘制共用图标。
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
// 对不同值类型保留选中语义与键盘操作。
export function Segments<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="ws-segment" role="group" aria-label={label}>
      {options.map(
        /* 渲染单个选项。 */ ([id, text]) => (
          <button
            type="button"
            key={id}
            aria-pressed={id === value}
            onClick={/* 更新范围或类别。 */ () => onChange(id)}
          >
            {text}
          </button>
        ),
      )}
    </div>
  );
}
// 保留导出、恢复和退出入口，在离开菜单与按取消键时关闭。
export function AccountMenu({ name, email, children }: { name: string; email: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(
    /* 监听菜单外的点击。 */ () => {
      // 仅在点击外部时收起。
      function outside(e: PointerEvent) {
        if (ref.current && !ref.current.contains(e.target as Node)) ref.current.open = false;
      }
      document.addEventListener("pointerdown", outside);
      return /* 注销全局事件。 */ () => document.removeEventListener("pointerdown", outside);
    },
    [],
  );
  return (
    <details
      ref={ref}
      className="ws-account"
      onKeyDown={
        /* 键盘关闭后恢复焦点。 */ (e) => {
          if (e.key === "Escape") {
            e.currentTarget.open = false;
            e.currentTarget.querySelector("summary")?.focus();
          }
        }
      }
      onBlur={
        /* 键盘移出时关闭。 */ (e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node))
            e.currentTarget.open = false;
        }
      }
    >
      <summary aria-label={name + " 的账户菜单"}>
        <span>{name.slice(0, 1)}</span>
        <strong>{name}</strong>
      </summary>
      <div
        className="ws-menu"
        onClick={
          /* 操作后收起。 */ () => {
            if (ref.current) ref.current.open = false;
          }
        }
      >
        <small>{email}</small>
        {children}
      </div>
    </details>
  );
}

// 读取当前主题，供 Canvas 图表与页面使用同一组颜色。
export function chartPalette(node: HTMLElement) {
  const style = getComputedStyle(node);
  // Canvas 不能直接解析 CSS 自定义属性。
  const color = (token: string) => style.getPropertyValue("--ws-" + token).trim();
  return {
    grid: color("rule"),
    label: color("muted"),
    accent: color("accent"),
    soft: color("soft"),
    surface: color("surface"),
    rise: color("rise"),
    fall: color("fall"),
  };
}

// 给非原生弹窗限定键盘焦点范围，关闭时回到操作入口。
export function focusPanel(panel: HTMLElement | null) {
  if (!panel) return;
  const trigger = document.activeElement;
  const close = panel.querySelector<HTMLButtonElement>(".modal-close");
  close?.focus({ preventScroll: true });
  // 每次重新读取可操作控件，适应条件字段、校验与保存状态。
  function handlePanelKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || !panel) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close?.click();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = Array.from(
      panel.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], summary, [tabindex]"),
    ).filter(
      /* 跳过折叠、隐藏或不可操作的控件。 */ (el) =>
        el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0,
    );
    const first = controls[0],
      last = controls.at(-1);
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  panel.addEventListener("keydown", handlePanelKey);
  return /* React 卸载或重建弹窗时移除监听。 */ () => {
    panel.removeEventListener("keydown", handlePanelKey);
    if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
  };
}
