"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import ClientIcon from "../ClientIcon";
import styles from "../clientes.module.css";

export default function ClientActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className={styles.actionsContainer} ref={menu}>
      <button type="button" aria-label="Más acciones" aria-controls={id} aria-expanded={open}
        ref={toggle} className={styles.actionsTrigger} onClick={() => setOpen(value => !value)}>
        <span>Más<span className={styles.actionsSuffix}> acciones</span></span>
        <ClientIcon name="more" />
      </button>
      <nav id={id} aria-label="Acciones del cliente" className={styles.actionMenu} hidden={!open}
        onSubmit={() => setOpen(false)}
        onClick={event => {
          if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
        }}>
        {children}
      </nav>
    </div>
  );
}
