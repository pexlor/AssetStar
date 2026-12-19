import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./market-error.css";

// MarketError 将行情错误收进图标，鼠标悬停、键盘聚焦和触屏点按均可查看。
export function MarketError({ label, message }: { label: string; message: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(/* 浮层挂到页面根部以避开卡片裁剪，并随触发按钮移动。 */ () => {
    if (!open) return;
    const button = trigger.current!;
    const tip = tooltip.current!;
    // position 优先放在图标上方以免遮住代码，空间不足时翻到下方。
    function position() {
      const rect = button.getBoundingClientRect();
      const x = rect.left + (rect.width - tip.offsetWidth) / 2;
      tip.style.left = Math.max(8, Math.min(x, document.documentElement.clientWidth - tip.offsetWidth - 8)) + "px";
      const above = rect.top - tip.offsetHeight;
      tip.style.top = (above >= 8 ? above : rect.bottom) + "px";
    }
    // dismiss 允许悬停时按 Escape 或点按浮层外部关闭。
    function dismiss(event: KeyboardEvent | PointerEvent) {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setOpen(false);
      } else if (!button.contains(event.target as Node) && !tip.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [open, message]);

  return (
    <span className="market-error"
      onPointerEnter={/* 触屏由点击控制，避免点按时先开后关。 */ event => {
        if (event.pointerType === "mouse") setOpen(true);
      }}
      onPointerLeave={/* 鼠标移出图标和提示后收起。 */ event => {
        if (event.pointerType === "mouse") setOpen(false);
      }}
    >
      <button type="button" ref={trigger} aria-label={label} aria-describedby={open ? id : undefined}
        onFocus={/* 键盘聚焦时显示详情。 */ () => setOpen(true)}
        onBlur={/* 移至下一个控件后收起。 */ () => setOpen(false)}
        onClick={/* 图标位于行情摘要中时，点按不切换该行的展开状态。 */ event => {
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
      >!</button>
      {open && createPortal(
        <span id={id} role="tooltip" ref={tooltip} className="market-error-tip">{message}</span>,
        document.body,
      )}
    </span>
  );
}
