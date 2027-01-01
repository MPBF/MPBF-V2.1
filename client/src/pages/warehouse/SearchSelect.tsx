import { useId, useState, type KeyboardEvent } from "react";

export type Option = { value: string; label: string; disabled?: boolean };

/** Searchable dropdown. The list sits in the flow, so a scrolling table never clips it. */
export default function SearchSelect({ options, value, onChange, label, placeholder, empty, disabled }: {
  options: Option[]; value: string; onChange: (value: string) => void;
  label: string; placeholder: string; empty: string; disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const selected = options.find(option => option.value === value);
  const words = query.trim().toLocaleLowerCase().split(/\s+/);
  const matches = options.filter(option => words.every(word => option.label.toLocaleLowerCase().includes(word)));
  const visible = matches.slice(0, 50);
  const index = Math.min(active, Math.max(0, visible.length - 1));
  const choose = (option?: Option) => {
    if (!option || option.disabled) return;
    onChange(option.value); setOpen(false); setQuery("");
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActive(Math.max(0, Math.min(visible.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open) choose(visible[index]);
    } else if (event.key === "Escape") { setOpen(false); setQuery(""); }
  };
  return <div className="search-select" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setOpen(false); setQuery(""); }
  }}>
    <input role="combobox" aria-expanded={open} aria-controls={id} aria-label={label} autoComplete="off" disabled={disabled}
      aria-activedescendant={open && visible[index] ? `${id}-${index}` : undefined}
      value={open ? query : selected?.label ?? ""} placeholder={open && selected ? selected.label : placeholder}
      onFocus={() => { setOpen(true); setActive(0); }} onClick={() => setOpen(true)} onKeyDown={keys}
      onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }} />
    {open && !disabled && <ul id={id} role="listbox">
      {visible.map((option, i) => <li key={option.value} id={`${id}-${i}`} role="option" aria-selected={option.value === value}
        aria-disabled={option.disabled} className={i === index ? "is-active" : ""}
        // Keep focus on the input so the list is not closed before the click lands.
        onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>{option.label}</li>)}
      {!visible.length && <li className="search-select-note">{empty}</li>}
      {matches.length > visible.length && <li className="search-select-note">+{matches.length - visible.length} …</li>}
    </ul>}
  </div>;
}
