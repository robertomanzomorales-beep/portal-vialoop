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
  const [passwordAction, setPasswordAction] = useState("keep");
  const remove = passwordAction === "remove";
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
        <input name="hostingUsername" defaultValue={access?.username} required={access?.hasPassword && !remove} autoComplete="off" spellCheck={false}
          autoCapitalize="none" placeholder="Usuario de acceso" />
      </label>
      <label className={styles.field}>
        <span>Servidor de hosting</span>
        <input name="hostingServer" defaultValue={access?.server} autoComplete="off" spellCheck={false}
          autoCapitalize="none" placeholder="Nombre del servidor o IP" />
      </label>
      {admin && managePassword && (
        <div className={`${styles.fullWidth} ${accessStyles.secretInput}`}>
          {access?.hasPassword && (
            <label className={styles.field}>
              <span>Contraseña de cPanel</span>
              <select value={passwordAction} onChange={event => setPasswordAction(event.target.value)}>
                <option value="keep">Conservar contraseña guardada</option>
                <option value="replace">Cambiar contraseña guardada</option>
                <option value="remove">Eliminar contraseña guardada</option>
              </select>
            </label>
          )}
          {(!access?.hasPassword || passwordAction === "replace") && (
            <>
              <label className={styles.field}>
                <span>{access?.hasPassword ? "Nueva contraseña" : "Contraseña de cPanel"}</span>
                <input name="hostingPassword" type="password" maxLength={1024} autoComplete="new-password"
                  required={access?.hasPassword} placeholder={access?.hasPassword ? undefined : "Opcional"} />
              </label>
              <small>Se guarda cifrada y solo pueden consultarla los administradores.</small>
            </>
          )}
          {remove && (
            <>
              <input type="hidden" name="removeHostingPassword" value="on" />
              <small role="alert">Al guardar se eliminará la contraseña de la ficha. La clave del servidor seguirá vigente.</small>
            </>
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
