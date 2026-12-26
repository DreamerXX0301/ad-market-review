import { createContext } from "react";

export const AIShell = createContext<{
  theme: string;
  mountMusic: (node: HTMLDivElement | null) => void;
  onTheme: () => void;
  menu: () => void;
  find: () => void;
  guide: () => void;
  home: string;
} | null>(null);
export function Logo() {
  return (
    <svg viewBox="0 0 42 36" width="38" height="34" aria-hidden="true">
      <circle cx="26.5" cy="12.5" r="11.3" fill="var(--sun)" />
      <path
        d="M1 29.5 13.5 9.7l5.05 8.23L23 10.6 37.3 32H15.2l-5.15-8.2-3.32 5.7H1Z"
        fill="currentColor"
      />
      <path d="m13.5 17 8.75 14.99h-4.5L11.4 20.7Z" fill="var(--surface)" />
    </svg>
  );
}
