import type { ReactNode } from 'react';

// The navigation's icons, drawn in Bifrost's stroke rules. Each stands beside its link's own words, so it says nothing
// to assistive technology.

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="shell-link-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** A page with lines. */
export function NotesIcon() {
  return (
    <Icon>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6M9 17h4" />
    </Icon>
  );
}

/** A board of three columns. */
export function ProjectsIcon() {
  return (
    <Icon>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M8 8v8M12 8v4M16 8v6" />
    </Icon>
  );
}

/** A bin. */
export function TrashIcon() {
  return (
    <Icon>
      <path d="M4 7h16M9 7V4h6v3" />
      <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
      <path d="M10 11v6M14 11v6" />
    </Icon>
  );
}

/** Two sliders. */
export function SettingsIcon() {
  return (
    <Icon>
      <path d="M4 8h7M17 8h3M4 16h3M13 16h7" />
      <circle cx="14" cy="8" r="3" />
      <circle cx="10" cy="16" r="3" />
    </Icon>
  );
}

/** A person. */
export function AccountIcon() {
  return (
    <Icon>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </Icon>
  );
}

/** An arrow out of a door. */
export function SignOutIcon() {
  return (
    <Icon>
      <path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" />
      <path d="M10 12h10M16 8l4 4-4 4" />
    </Icon>
  );
}

/** An arrow into a door. */
export function SignInIcon() {
  return (
    <Icon>
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="M4 12h10M10 8l4 4-4 4" />
    </Icon>
  );
}
