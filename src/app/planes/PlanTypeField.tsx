import { PlanType } from "@/generated/prisma/enums";
import styles from "./planes.module.css";

export const planTypeLabels: Record<PlanType, string> = {
  ESSENTIAL: "Esencial",
  MANAGEMENT: "Gestión",
  ACTIVE: "Activo",
  CUSTOM: "Personalizado",
};

type Props = {
  current?: PlanType;
  plans: { type: PlanType; name: string }[];
};

export default function PlanTypeField({ current, plans }: Props) {
  return (
    <label className={styles.field}>
      <span>Tipo de plan *</span>
      <select defaultValue={current ?? ""} name="type" required>
        {!current && <option disabled value="">Seleccionar tipo</option>}
        {Object.values(PlanType).map(type => {
          const used = type !== current && plans.find(plan => plan.type === type);
          return (
            <option key={type} value={type} disabled={Boolean(used)}>
              {planTypeLabels[type]}{used && " · En uso por " + used.name}
            </option>
          );
        })}
      </select>
      <small>Cada tipo admite un plan, incluso si está desactivado.</small>
    </label>
  );
}
