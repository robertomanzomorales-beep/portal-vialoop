"use client";

import Image from "next/image";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { logout } from "@/app/login/actions";
import type { PortalAlertSummary } from "@/lib/portal-alerts";
import ClientFinder from "./ClientFinder";
import styles from "./PortalLayout.module.css";

type PortalUser = {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "COLLABORATOR";
};

type PortalLayoutProps = {
  children: ReactNode;
  user: PortalUser;
  alerts: PortalAlertSummary;
};

type NavigationIconName =
  | "dashboard"
  | "quote"
  | "sale"
  | "expense"
  | "charge"
  | "clients"
  | "plan"
  | "subscription"
  | "renewal"
  | "payment"
  | "team";

type NavigationItem = {
  label: string;
  href: string;
  icon: NavigationIconName;
  adminOnly?: boolean;
};

type NavigationGroup = {
  label: string;
  items: NavigationItem[];
};

const portalLogo = "/logo-negro-vialoop-transparente.webp";

const navigationGroups: NavigationGroup[] = [
  {
    label: "General",
    items: [{ label: "Dashboard", href: "/", icon: "dashboard" }],
  },
  {
    label: "Comercial",
    items: [
      { label: "Clientes", href: "/clientes", icon: "clients" },
      { label: "Cotizaciones", href: "/cotizaciones", icon: "quote" },
      { label: "Ventas", href: "/ventas", icon: "sale" },
    ],
  },
  {
    label: "Finanzas",
    items: [
      { label: "Cobros", href: "/cobros", icon: "charge" },
      { label: "Pagos y hosting", href: "/pagos", icon: "payment" },
      { label: "Gastos", href: "/gastos", icon: "expense" },
    ],
  },
  {
    label: "Recurrentes",
    items: [
      {
        label: "Suscripciones",
        href: "/suscripciones",
        icon: "subscription",
      },
      { label: "Renovaciones", href: "/renovaciones", icon: "renewal" },
      { label: "Planes", href: "/planes", icon: "plan" },
    ],
  },
  {
    label: "Configuración",
    items: [
      {
        label: "Equipo",
        href: "/equipo",
        icon: "team",
        adminOnly: true,
      },
    ],
  },
];

function isCurrentRoute(pathname: string, href: string) {
  if (href === "/") {
    return pathname === "/";
  }

  if (href === "/clientes" && /^\/(?:solicitudes|hosting\/correos|planificacion)(?:\/|$)/.test(pathname)) {
    return true;
  }

  return pathname === href || pathname.startsWith(`${href}/`);
}

function getInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);

  if (words.length === 0) {
    return "VL";
  }

  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }

  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function getRoleLabel(role: PortalUser["role"]) {
  return role === "ADMIN" ? "Administrador" : "Colaborador";
}

function NavigationIcon({ name }: { name: NavigationIconName }) {
  const icon = (() => {
    switch (name) {
      case "dashboard":
        return (
          <>
            <rect height="6" rx="1.5" width="6" x="2.5" y="2.5" />
            <rect height="6" rx="1.5" width="6" x="11.5" y="2.5" />
            <rect height="6" rx="1.5" width="6" x="2.5" y="11.5" />
            <rect height="6" rx="1.5" width="6" x="11.5" y="11.5" />
          </>
        );
      case "quote":
        return (
          <>
            <path d="M5 2.5h7l3 3V17.5H5Z" />
            <path d="M12 2.5v3h3M7.5 9h5M7.5 12h5" />
          </>
        );
      case "sale":
        return (
          <>
            <path d="M3 16.5V11l4-3 3 2 6-6" />
            <path d="M12.5 4H16v3.5" />
          </>
        );
      case "expense":
        return (
          <>
            <path d="M3 5.5h14v10H3Z" />
            <path d="M5.5 5.5V3.5h9v2M6.5 10.5h7M10 8v5" />
          </>
        );
      case "charge":
        return (
          <>
            <path d="M4 2.5h12v15l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3Z" />
            <path d="M7 7h6M7 10h6M7 13h3" />
          </>
        );
      case "clients":
        return (
          <>
            <circle cx="8" cy="7" r="3" />
            <path d="M2.8 16.5c.4-3 2.2-4.6 5.2-4.6s4.8 1.6 5.2 4.6" />
            <path d="M13.2 5.1a2.8 2.8 0 0 1 0 4.9M14 12c2 .3 3.1 1.8 3.4 4" />
          </>
        );
      case "plan":
        return (
          <>
            <path d="m10 2.5 7 3.5-7 3.5L3 6Z" />
            <path d="m3 10 7 3.5 7-3.5M3 14l7 3.5 7-3.5" />
          </>
        );
      case "subscription":
        return (
          <>
            <path d="M7.7 12.3 6.2 13.8a3 3 0 0 1-4.2-4.2L5.6 6a3 3 0 0 1 4.2 0" />
            <path d="m12.3 7.7 1.5-1.5A3 3 0 0 1 18 10.4L14.4 14a3 3 0 0 1-4.2 0" />
            <path d="m7 13 6-6" />
          </>
        );
      case "renewal":
        return (
          <>
            <path d="M16.8 7A7 7 0 0 0 4.2 5.1L2.5 7" />
            <path d="M2.5 3.5V7H6" />
            <path d="M3.2 13A7 7 0 0 0 15.8 14.9l1.7-1.9" />
            <path d="M17.5 16.5V13H14" />
          </>
        );
      case "payment":
        return (
          <>
            <rect height="13" rx="2" width="16" x="2" y="3.5" />
            <path d="M2 7.5h16M5 12.5h3" />
          </>
        );
      case "team":
        return (
          <>
            <circle cx="7" cy="7" r="3" />
            <circle cx="14.5" cy="8" r="2.5" />
            <path d="M2 16.5c.4-3 2.1-4.5 5-4.5s4.6 1.5 5 4.5M12.3 12.5c2.9-.5 5 .9 5.5 3.5" />
          </>
        );
    }
  })();

  return (
    <svg
      aria-hidden="true"
      className={styles.navigationIcon}
      fill="none"
      viewBox="0 0 20 20"
    >
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5">
        {icon}
      </g>
    </svg>
  );
}

function SidebarToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 20 20">
      <rect height="15" rx="2" width="15" x="2.5" y="2.5" />
      <path d="M7 2.5v15" />
      <path d={collapsed ? "m10 7 3 3-3 3" : "m13 7-3 3 3 3"} />
    </svg>
  );
}

function LogoutIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 20 20">
      <path d="M8 3H4.5A1.5 1.5 0 0 0 3 4.5v11A1.5 1.5 0 0 0 4.5 17H8" />
      <path d="M11 6.5 14.5 10 11 13.5M6.5 10h8" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 20 20">
      <path d="M4.5 13.8h11l-1.2-1.6V8.4a4.3 4.3 0 0 0-8.6 0v3.8Z" />
      <path d="M8.2 15.2a1.9 1.9 0 0 0 3.6 0" />
    </svg>
  );
}

function NavigationProgress() {
  const { pending } = useLinkStatus();
  return pending ? <i role="status" aria-label="Abriendo módulo" className={styles.navigationPending} /> : null;
}

export default function PortalLayout({ children, user, alerts }: PortalLayoutProps) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [filter, setFilter] = useState("all");
  const [fresh, setFresh] = useState<PortalAlertSummary | null>(null);
  const [refreshStatus, setRefreshStatus] = useState<"loading" | "ready" | "failed">(
    alerts.timestamp ? "ready" : "loading",
  );
  const [refreshRequest, setRefreshRequest] = useState(alerts.timestamp ? 0 : 1);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuCloseRef = useRef<HTMLButtonElement>(null);
  const alertDockRef = useRef<HTMLDivElement>(null);

  const visibleNavigationGroups = useMemo(
    () =>
      navigationGroups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) => !item.adminOnly || user.role === "ADMIN",
          ),
        }))
        .filter((group) => group.items.length > 0),
    [user.role],
  );

  useEffect(() => {
    const currentTheme =
      document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const frame = window.requestAnimationFrame(() => setTheme(currentTheme));

    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setSidebarCollapsed(
        window.localStorage.getItem("portal-vialoop-sidebar") === "collapsed",
      );
    });

    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    const mobile = window.matchMedia("(max-width: 820px)");
    const handleResize = () => {
      if (!mobile.matches) setMenuOpen(false);
    };
    const trigger = menuButtonRef.current;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };

    document.body.style.overflow = "hidden";
    menuCloseRef.current?.focus();
    document.addEventListener("keydown", handleKeyDown);
    mobile.addEventListener("change", handleResize);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
      mobile.removeEventListener("change", handleResize);
      if (mobile.matches) trigger?.focus({ preventScroll: true });
    };
  }, [menuOpen]);

  useEffect(() => {
    // Direct entry to a module defers this query until after hydration.
    // A failed request waits for explicit interaction before retrying.
    if (!refreshRequest) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setRefreshStatus("failed");
    }, 12_000);

    fetch("/api/avisos", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const summary = await response.json();
        if (!controller.signal.aborted) {
          setFresh(summary);
          setRefreshStatus("ready");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setRefreshStatus("failed");
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [refreshRequest]);

  const refreshAlerts = () => {
    if (refreshStatus === "loading") return;
    setRefreshStatus("loading");
    setRefreshRequest((current) => current + 1);
  };

  useEffect(() => {
    if (!alertsOpen) return;

    const closeIfOutside = (event: Event) => {
      if (
        alertDockRef.current &&
        event.target instanceof Node &&
        !alertDockRef.current.contains(event.target)
      ) {
        setAlertsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAlertsOpen(false);
        alertDockRef.current?.querySelector("button")?.focus();
      }
    };

    document.addEventListener("pointerdown", closeIfOutside);
    document.addEventListener("focusin", closeIfOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", closeIfOutside);
      document.removeEventListener("focusin", closeIfOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [alertsOpen]);

  const initials = getInitials(user.name);
  const inMail = pathname === "/hosting/correos";
  // A local hash switch keeps the client, the draft and its send identifier.
  const HistoryLink = inMail ? "a" : Link;
  const handleNavigation = () => {
    setMenuOpen(false);
    setAlertsOpen(false);
  };

  const setPortalTheme = (nextTheme: "light" | "dark") => {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    window.localStorage.setItem("portal-vialoop-theme", nextTheme);
  };

  const toggleSidebar = () => {
    setSidebarCollapsed((current) => {
      const next = !current;
      window.localStorage.setItem(
        "portal-vialoop-sidebar",
        next ? "collapsed" : "expanded",
      );
      return next;
    });
  };

  const brand = (
    <>
      <span className={styles.brandMark}>
        <Image
          alt=""
          aria-hidden="true"
          className={styles.brandLogo}
          height={40}
          preload
          src={portalLogo}
          width={40}
        />
      </span>
      <span className={styles.brandText}>
        <strong>Vialoop</strong>
      </span>
    </>
  );

  const summary = fresh && fresh.timestamp > alerts.timestamp ? fresh : alerts;
  const categories = [
    { value: "all", label: "Todos" },
    { value: "mail", label: "Correos" },
    { value: "request", label: "Solicitudes" },
    { value: "renewal", label: "Renovaciones" },
    { value: "task", label: "Tareas" },
    { value: "payment", label: "Pagos" },
    { value: "expense", label: "Gastos" },
  ];
  const visibleAlerts = summary.items.filter((alert) => filter === "all" || alert.kind === filter);
  const notificationControl = (
    <div className={styles.alertDock} ref={alertDockRef}>
      <button
        aria-controls={alertsOpen ? "portal-alerts" : undefined}
        aria-expanded={alertsOpen}
        aria-label={summary.timestamp ? `Consultar avisos operativos · ${summary.total}` : "Consultar avisos operativos"}
        className={`${styles.alertButton} ${summary.critical > 0 ? styles.alertButtonCritical : ""}`}
        onClick={() => {
          setFilter("all");
          if (!alertsOpen) refreshAlerts();
          setAlertsOpen((current) => !current);
        }}
        type="button"
      >
        <AlertIcon />
        {summary.total > 0 ? <span aria-hidden="true">{summary.total > 99 ? "99+" : summary.total}</span> : null}
      </button>

      {alertsOpen ? (
        <section aria-label="Avisos operativos" className={styles.alertPopover} id="portal-alerts">
          <header className={styles.alertPopoverHeader}>
            <strong>Avisos operativos</strong>
            <small role="status">
              {refreshStatus === "loading" ? "Actualizando…"
                : refreshStatus === "failed" ? "Sin actualizar"
                : summary.critical === 1 ? "1 requiere atención"
                : summary.critical > 1 ? `${summary.critical} requieren atención` : "Sin urgencias"}
            </small>
          </header>

          <div className={styles.alertFilters} role="group" aria-label="Filtrar avisos">
            {categories.map(({ value, label }) => {
              const count = value === "all" ? summary.total : summary.items.filter((item) => item.kind === value).length;
              if (!count && value !== filter) return null;
              return (
                <button type="button" aria-pressed={filter === value} key={value} onClick={() => setFilter(value)}>
                  {label} {count}
                </button>
              );
            })}
          </div>
          {refreshStatus === "failed" && (
            <div className={styles.alertRetry}>
              <span>{summary.timestamp ? "Mostrando la última consulta." : "No se pudieron consultar los avisos."}</span>
              <button type="button" onClick={refreshAlerts}>Reintentar</button>
            </div>
          )}
          {visibleAlerts.length > 0 ? (
            <div className={styles.alertList} key={filter}>
              {visibleAlerts.map((alert) => (
                <Link className={styles.alertItem} href={alert.href} key={alert.id} prefetch={false} onNavigate={handleNavigation}>
                  <i
                    className={
                      alert.tone === "critical"
                        ? styles.alertToneCritical
                        : alert.tone === "warning" ? styles.alertToneWarning : styles.alertToneNeutral
                    }
                  />
                  <span>
                    <small>{alert.label} · {alert.dateLabel}</small>
                    <strong>{alert.title}</strong>
                    <em>{alert.detail}</em>
                  </span>
                </Link>
              ))}
            </div>
          ) : refreshStatus === "ready" && (
            <div className={styles.alertEmpty}>
              <strong>Todo al día</strong>
              <p>Sin avisos pendientes para esta selección.</p>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );

  return (
    <div className={styles.shell}>
      {menuOpen && (
        <button
          aria-hidden="true"
          tabIndex={-1}
          className={styles.backdrop}
          onClick={() => setMenuOpen(false)}
          type="button"
        />
      )}

      <aside
        className={`${styles.sidebar} ${sidebarCollapsed ? styles.sidebarCollapsed : ""} ${menuOpen ? styles.sidebarOpen : ""}`}
        id="portal-navigation"
        role={menuOpen ? "dialog" : undefined}
        aria-modal={menuOpen || undefined}
        aria-label="Menú principal"
      >
        <div className={styles.sidebarHeader}>
          <Link
            className={styles.brand}
            href="/"
            aria-label="Vialoop · Dashboard"
            onNavigate={handleNavigation}
          >
            {brand}
            <NavigationProgress />
          </Link>

          <button
            aria-label={sidebarCollapsed ? "Expandir menú" : "Contraer menú"}
            className={styles.collapseButton}
            onClick={toggleSidebar}
            title={sidebarCollapsed ? "Expandir menú" : "Contraer menú"}
            type="button"
          >
            <SidebarToggleIcon collapsed={sidebarCollapsed} />
          </button>

          <button
            aria-label="Cerrar menú"
            className={styles.sidebarClose}
            ref={menuCloseRef}
            onClick={() => setMenuOpen(false)}
            type="button"
          >
            ×
          </button>
        </div>

        <nav aria-label="Navegación principal" className={styles.navigation}>
          {visibleNavigationGroups.map((group) => (
              <div className={styles.navigationGroup} key={group.label}>
                {group.label !== "General" && <p className={styles.navigationLabel}>{group.label}</p>}

                {group.items.map((item) => {
                  const isActive = isCurrentRoute(pathname, item.href);

                  return (
                    <Link
                      aria-current={isActive ? "page" : undefined}
                      className={isActive ? styles.activeLink : undefined}
                      href={item.href}
                      key={item.href}
                      aria-label={item.label}
                      onNavigate={handleNavigation}
                      title={sidebarCollapsed ? item.label : undefined}
                    >
                      <NavigationIcon name={item.icon} />
                      <span>{item.label}</span>
                      <NavigationProgress />
                    </Link>
                  );
                })}
              </div>
          ))}
        </nav>

        <div className={styles.sidebarFooter}>
          <div className={styles.userRow}>
            <div className={styles.avatar}>{initials}</div>
            <div className={styles.userDetails}>
              <strong>{user.name}</strong>
              <span>{getRoleLabel(user.role)}</span>
              <small title={user.email}>{user.email}</small>
            </div>
          </div>

          <form action={logout}>
            <button className={styles.logoutButton} aria-label="Cerrar sesión" title="Cerrar sesión" type="submit">
              <LogoutIcon />
            </button>
          </form>
        </div>
      </aside>

      <div inert={menuOpen} className={`${styles.main} ${sidebarCollapsed ? styles.mainCollapsed : ""}`}>
        <header className={styles.topbar}>
          <div className={styles.topbarInner}>
            <Link className={styles.mobileBrand} href="/" onNavigate={handleNavigation}>
              {brand}
              <NavigationProgress />
            </Link>
            <ClientFinder />
            <div className={styles.topbarActions}>
              <HistoryLink
                className={styles.mailLink}
                href={inMail ? "#historial" : "/hosting/correos#historial"}
                onClick={handleNavigation}
                aria-label="Historial de correos"
                title="Historial de correos"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                  <rect x="2" y="3.75" width="16" height="12.5" rx="2.2" />
                  <path d="m3 5 6.1 4.65a1.5 1.5 0 0 0 1.8 0L17 5" />
                </svg>
                <span>Correos</span>
              </HistoryLink>
              <button
                type="button"
                className={styles.themeButton}
                aria-label={theme === "light" ? "Activar modo oscuro" : "Activar modo claro"}
                title={theme === "light" ? "Activar modo oscuro" : "Activar modo claro"}
                onClick={() => setPortalTheme(theme === "light" ? "dark" : "light")}
              >
                <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                  {theme === "light"
                    ? <path d="M17 11A7.2 7.2 0 0 1 9 3a7.15 7.15 0 1 0 8 8Z" />
                    : <><circle cx="10" cy="10" r="3.6" /><path d="M10 1.5v2m0 13v2m-8.5-8.5h2m13 0h2M4 4l1.4 1.4m9.2 9.2L16 16M4 16l1.4-1.4m9.2-9.2L16 4" /></>}
                </svg>
              </button>
              {notificationControl}
              <button
                aria-controls="portal-navigation"
                aria-expanded={menuOpen}
                aria-label={menuOpen ? "Cerrar menú" : "Abrir menú"}
                className={styles.menuButton}
                ref={menuButtonRef}
                onClick={() => {
                  setAlertsOpen(false);
                  setMenuOpen((current) => !current);
                }}
                type="button"
              >
                <span />
                <span />
              </button>
            </div>
          </div>
          <div className={styles.routeProgress} aria-hidden="true"><i /></div>
        </header>
        {children}
      </div>
    </div>
  );
}
