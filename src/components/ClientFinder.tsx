"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { Client } from "@/generated/prisma/client";
import { clientLabels } from "@/app/clientes/client-view";
import { normalizeClientSearch } from "@/lib/client-search";
import styles from "./ClientFinder.module.css";

type Entry = Pick<Client, "id" | "status" | "businessName" | "tradeName" | "mainContactName" | "email" | "rut" | "phone"> & {
  projects: { domain: string | null }[];
};

function SearchIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6">
      <circle cx="8.4" cy="8.4" r="5.9" />
      <path d="m13 13 4.4 4.4" strokeLinecap="round" />
    </svg>
  );
}

function FinderContents({ close }: { close: () => void }) {
  const [records, setRecords] = useState<Entry[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const results = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    fetch("/api/clientes/busqueda", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error();
        const list = await response.json();
        if (!Array.isArray(list)) throw new Error();
        if (disposed) return;
        setRecords(list);
        setState("ready");
      })
      .catch(() => { if (!disposed) setState("error"); })
      .finally(() => clearTimeout(timeout));
    return () => {
      disposed = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const index = useMemo(() => records.map(client => {
    const fields = [client.businessName, client.tradeName, client.mainContactName,
      client.email, client.rut, client.phone, ...client.projects.map(p => p.domain)];
    return { client, terms: fields.map(field => normalizeClientSearch(field ?? "")).join(" ") };
  }), [records]);
  const words = query.split(/\s+/).map(normalizeClientSearch).filter(Boolean);
  const matches = index.filter(({ terms, client }) => words.length
    ? words.every(word => terms.includes(word))
    : client.status === "ACTIVE");
  const visible = matches.slice(0, words.length ? 8 : 5);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (!visible.length || event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      results.current?.children[selected]?.querySelector("a")?.click();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = (selected + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
    setSelected(next);
    results.current?.children[next]?.scrollIntoView({ block: "nearest" });
  }

  return (
    <>
      <div className={styles.search}>
        <SearchIcon />
        <input
          type="search"
          aria-label="Buscar cliente"
          placeholder="Cliente, dominio, correo o RUT"
          autoComplete="off"
          maxLength={140}
          onKeyDown={navigate}
          onChange={event => { setQuery(event.target.value); setSelected(0); }}
          value={query}
        />
        <button type="button" aria-label="Cerrar buscador" onClick={close}>×</button>
      </div>
      <p role="status" className={styles.status}>
        {state === "loading" ? "Buscando clientes…" :
          state === "error" ? "No se pudo cargar el directorio. Vuelve a abrir el buscador." :
          !visible.length ? "Sin coincidencias" :
          !words.length ? "Clientes actualizados recientemente" :
          matches.length === 1 ? "1 cliente" : `${matches.length} clientes`}
      </p>
      <ul ref={results} className={styles.results}>
        {visible.map(({ client }, i) => {
          const name = client.tradeName || client.businessName;
          const id = client.id;
          const detail = client.projects.find(p => p.domain)?.domain || client.email || client.mainContactName;
          return (
            <li key={id} className={i === selected ? styles.selected : undefined}>
              <Link href={`/clientes/${id}`} onNavigate={close} prefetch={false} aria-label={`Abrir ficha de ${name}`}>
                <strong>{name}</strong>
                <small>{client.status !== "ACTIVE" && `${clientLabels[client.status]} · `}{detail}</small>
              </Link>
              <Link href={`/clientes/${id}?vista=correos#redactar`} aria-label={`Enviar correo a ${name}`} onNavigate={close} prefetch={false}>Correo</Link>
              <Link href={`/clientes/${id}#acceso`} aria-label={`Acceso a hosting de ${name}`} onNavigate={close} prefetch={false}>Hosting</Link>
              <Link href={`/clientes/${id}?vista=movimientos`} aria-label={`Ventas de ${name}`} onNavigate={close} prefetch={false}>Ventas</Link>
            </li>
          );
        })}
      </ul>
      <div className={styles.footer}>
        <Link href={query.trim() ? `/clientes?q=${encodeURIComponent(query.trim())}` : "/clientes"} onNavigate={close}>
          Ver en el directorio
        </Link>
        <Link href="/clientes/nuevo" onNavigate={close}>Nuevo cliente</Link>
      </div>
    </>
  );
}

const subscribeToPlatform = () => () => {};

export default function ClientFinder() {
  const shortcutLabel = useSyncExternalStore(
    subscribeToPlatform,
    () => /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K",
    () => "",
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (document.querySelector("dialog[open], [aria-modal=true]")) return;
      event.preventDefault();
      setOpen(true);
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const close = () => dialog.current?.close();

  return (
    <>
      <button
        className={styles.trigger}
        type="button"
        aria-label="Buscar cliente"
        aria-keyshortcuts="Meta+k Control+k"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <SearchIcon />
        <span>Buscar cliente</span>
        <kbd aria-hidden="true">{shortcutLabel}</kbd>
      </button>
      <dialog
        ref={dialog}
        aria-label="Buscar cliente"
        className={styles.finder}
        onClose={() => setOpen(false)}
        onClick={event => { if (event.target === event.currentTarget) close(); }}
      >
        {open && <div><FinderContents close={close} /></div>}
      </dialog>
    </>
  );
}
