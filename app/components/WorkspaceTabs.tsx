import type { KeyboardEvent, ReactNode } from "react";
import { getNextWorkspaceTab } from "../lib/workspace-tabs";

export type WorkspaceTab<T extends string> = { id: T; label: string };

type WorkspaceTabsProps<T extends string> = {
  tabs: readonly WorkspaceTab<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  id: string;
};

export function WorkspaceTabs<T extends string>({ tabs, value, onChange, label, id }: WorkspaceTabsProps<T>) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const next = getNextWorkspaceTab(tabs.map((tab) => tab.id), value, event.key);
    if (!next) return;
    event.preventDefault();
    onChange(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }

  return <div className="workspace-tabs" role="tablist" aria-label={label}>
    {tabs.map((tab) => <button key={tab.id} id={`${id}-tab-${tab.id}`} type="button" role="tab" aria-selected={value === tab.id} aria-controls={`${id}-panel`} tabIndex={value === tab.id ? 0 : -1} className={value === tab.id ? "selected" : ""} onClick={() => onChange(tab.id)} onKeyDown={handleKeyDown}>{tab.label}</button>)}
  </div>;
}

export function WorkspaceTabPanel({ id, tabId, children }: { id: string; tabId: string; children: ReactNode }) {
  return <div className="workspace-tab-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tabId}`} tabIndex={0}>{children}</div>;
}
