import type { ButtonHTMLAttributes, ComponentProps } from "react";
import { PopoverLayer } from "./popover";

export function DropdownMenu(props: Omit<ComponentProps<typeof PopoverLayer>, "menu">) {
  return <PopoverLayer {...props} menu />;
}

export function DropdownMenuItem({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...props}
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm outline-none transition-[background-color,color,transform] duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus:bg-clinical-surface-subtle focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-clinical-primary active:scale-[0.99] disabled:opacity-50 disabled:active:scale-100 lg:min-h-9 ${className}`}
    />
  );
}

export function DropdownMenuSeparator() {
  return <hr className="my-1 border-t border-clinical-border" />;
}
