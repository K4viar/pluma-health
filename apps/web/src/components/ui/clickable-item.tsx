import type { HTMLAttributes } from "react";
import { clickableRowClass, rowActivationHandler } from "./clickable-row";

type ClickableItemProps = Omit<HTMLAttributes<HTMLElement>, "onClick"> & {
  as: "article" | "li";
  onActivate?: (() => void) | undefined;
};

/**
 * Semantic row/card container that delegates pointer clicks on dead area to
 * the row's primary action while keeping the inner Link or button as the sole
 * keyboard target. Callers passing `onActivate` must render a keyboard-
 * focusable primary link or button inside the item.
 */
export function ClickableItem({
  as,
  onActivate,
  className = "",
  children,
  ...rest
}: ClickableItemProps) {
  if (!onActivate) {
    return as === "li" ? (
      <li {...rest} className={className}>
        {children}
      </li>
    ) : (
      <article {...rest} className={className}>
        {children}
      </article>
    );
  }
  const handleClick = rowActivationHandler(onActivate);
  const mergedClassName = `${className ? `${className} ` : ""}${clickableRowClass}`;
  /* eslint-disable jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- Whole-row pointer delegation complements the row's keyboard-focusable primary link or button without nesting interactive roles. */
  return as === "li" ? (
    <li {...rest} className={mergedClassName} onClick={handleClick}>
      {children}
    </li>
  ) : (
    <article {...rest} className={mergedClassName} onClick={handleClick}>
      {children}
    </article>
  );
  /* eslint-enable jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */
}
