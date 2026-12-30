import { useTheme } from "../../contexts/ThemeContext";

const themeOptions = [
  { value: "light", label: "Claro" },
  { value: "dark", label: "Escuro" },
  { value: "system", label: "Sistema" },
] as const;

const optionFocusClassName =
  "focus-visible:ring-2 focus-visible:ring-clinical-primary focus-visible:ring-offset-2 focus-visible:ring-offset-clinical-bg dark:focus-visible:ring-clinical-primary dark:focus-visible:ring-offset-clinical-bg";
const selectedOptionClassName =
  "border-clinical-primary bg-clinical-primary text-clinical-primary-foreground";
const unselectedOptionClassName =
  "border-transparent bg-transparent text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-text";

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <fieldset className="inline-flex min-w-0 shrink-0 gap-0.5 rounded-md border border-clinical-border bg-clinical-surface p-0.5">
      <legend className="sr-only">Tema</legend>
      {themeOptions.map(({ value, label }) => {
        const selected = (theme ?? "system") === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            onClick={() => setTheme(value)}
            className={`min-h-8 min-w-14 rounded-sm border px-2.5 text-xs font-semibold transition-[background-color,border-color,color,transform] duration-[var(--motion-duration-fast)] active:scale-[0.97] ${optionFocusClassName} ${
              selected ? selectedOptionClassName : unselectedOptionClassName
            }`}
          >
            {label}
          </button>
        );
      })}
    </fieldset>
  );
}

export default ThemeToggle;
