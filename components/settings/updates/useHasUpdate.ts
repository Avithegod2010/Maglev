import type { UpdateState } from '../../../utils/update/machine';
import { useManagedCheck, useUpdateState } from '../../../utils/update';
import { dropsFind } from '../../../utils/update/rules';

/** The update this state is about, when there is one the card can show. */
export function updateInfoOf(s: UpdateState) {
  return 'info' in s ? s.info : null;
}

/** Whether a newer version is waiting, and which one (shared by About and Updates). */
export function useHasUpdate() {
  const update = useUpdateState();
  const managedCheck = useManagedCheck();
  // A failure that dropped its find still carries it, but there is nothing to install: Check for updates shows instead.
  const dropped = (update.kind === 'downloadFailed' || update.kind === 'installFailed') && dropsFind(update.code);
  const info = dropped ? null : updateInfoOf(update);
  const newerManaged = managedCheck.status === 'newer' ? managedCheck.info : null;
  const hasUpdate = (info !== null && update.kind !== 'done') || newerManaged !== null;
  const version = (info?.version ?? newerManaged?.version) as string | undefined;
  return { update, managedCheck, info, newerManaged, hasUpdate, version };
}
