"use client";

import { useRef, useState } from "react";
import { suggestedPanel, type HostingAccessMetadata } from "@/lib/hosting-access";
import styles from "../clientes.module.css";
import accessStyles from "./hosting.module.css";

type Props = {
  version: string;
  admin: boolean;
  access: HostingAccessMetadata | null;
  domain?: string | null;
  managePassword?: boolean;
};

export default function HostingFields({ version, admin, access, domain, managePassword }: Props) {
  const panel = useRef<HTMLInputElement>(null);
  const [remove, setRemove] = useState(false);
  const suggested = suggestedPanel(domain);

  return (
    <div className={styles.formGrid}>
      <input name="hostingAccessVersion" type="hidden" value={version} />
      <label className={`${styles.field} ${styles.fullWidth}`}>
        <span>Enlace de cPanel</span>
        <input ref={panel} defaultValue={access?.panelUrl} name="hostingPanelUrl" type="text" inputMode="url"
          autoComplete="off" spellCheck={false} autoCapitalize="none" placeholder="https://servidor.cl:2083/" />
      </label>
      {suggested && !access?.panelUrl && (
        <div className={`${styles.fullWidth} ${accessStyles.suggestion}`}>
          <button className={styles.textLink} type="button" onClick={() => {
            if (panel.current) {
              panel.current.value = suggested;
              panel.current.focus();
            }
          }}>Usar {suggested}</button>
        </div>
      )}
      <label className={styles.field}>
        <span>Usuario de cPanel</span>
        <input name="hostingUsername" defaultValue={access?.username} autoComplete="off" spellCheck={false}
          autoCapitalize="none" placeholder="Usuario de acceso" />
      </label>
      <label className={styles.field}>
        <span>Servidor de hosting</span>
        <input name="hostingServer" defaultValue={access?.server} autoComplete="off" spellCheck={false}
          autoCapitalize="none" placeholder="Nombre del servidor o IP" />
      </label>
      {admin && managePassword && (
        <div className={`${styles.fullWidth} ${accessStyles.secretInput}`}>
          <label className={styles.field}>
            <span>{access?.hasPassword ? "Nueva contraseña" : "Contraseña de cPanel"}</span>
            <input name="hostingPassword" type="password" maxLength={1024} autoComplete="new-password"
              disabled={remove} placeholder={access?.hasPassword ? "En blanco conserva la contraseña actual" : "Opcional"} />
          </label>
          <small>Se guarda cifrada y solo pueden consultarla los administradores.</small>
          {access?.hasPassword && (
            <label className={accessStyles.remove}>
              <input type="checkbox" name="removeHostingPassword" checked={remove}
                onChange={event => setRemove(event.target.checked)} />
              Eliminar contraseña guardada
            </label>
          )}
        </div>
      )}
      <label className={styles.field}>
        <span>Cuenta o referencia</span>
        <input name="hostingAccountReference" defaultValue={access?.accountReference} autoComplete="off"
          placeholder="ID del proveedor" />
      </label>
      {admin && (
        <>
          <label className={styles.field}>
            <span>Correo de recuperación</span>
            <input name="hostingRecoveryEmail" type="email" autoComplete="off" defaultValue={access?.recoveryEmail} />
          </label>
          <label className={`${styles.field} ${styles.fullWidth}`}>
            <span>Referencia de bóveda</span>
            <input name="hostingCredentialReference" autoComplete="off" defaultValue={access?.credentialReference}
              placeholder="Nombre de la entrada en el gestor de contraseñas" />
          </label>
          <label className={`${styles.field} ${styles.fullWidth}`}>
            <span>Notas de acceso</span>
            <textarea name="hostingAccessNotes" rows={2} defaultValue={access?.notes}
              placeholder="Verificación en dos pasos, contacto o instrucciones del proveedor" />
          </label>
        </>
      )}
    </div>
  );
}
