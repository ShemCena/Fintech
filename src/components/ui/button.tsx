import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/fintech-api";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "icon";

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "border-transparent bg-accent-primary text-accent-foreground hover:bg-accent-primary-hover",
  secondary:
    "border-border-subtle bg-surface text-text-primary hover:bg-muted",
  ghost:
    "border-transparent bg-transparent text-text-secondary hover:bg-muted hover:text-text-primary",
  danger:
    "border-transparent bg-danger-solid text-danger-foreground hover:bg-danger-solid-hover",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "h-10 min-w-10 px-3 text-xs gap-1.5 md:h-8 md:min-w-0",
  md: "h-10 min-w-10 px-3.5 text-sm gap-2 md:h-9 md:min-w-0",
  icon: "aa-press-icon h-10 w-10 min-w-10 p-0 md:h-8 md:w-8 md:min-w-0",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant = "secondary", size = "md", type = "button", ...props },
    ref,
  ) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        "aa-press inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border font-medium select-none",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
        "disabled:pointer-events-none disabled:opacity-50",
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      {...props}
    />
  ),
);

Button.displayName = "Button";
