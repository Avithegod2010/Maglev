import { useEffect, useRef } from 'react';
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { useEngineActions } from '../../context/EngineContext';
import { startDebugActions, type RouteNow } from '../../utils/debug/debugActions';
import { debugActionsOn } from '../../utils/debug/uiTrace';

/**
 * Listens for debug actions (adb broadcasts, see utils/debug/debugActions.ts). Rendered once, by the root layout; in the
 * released app and in a build with debug hooks off it renders nothing and runs no hooks.
 */
export function DebugActionHost() {
  return debugActionsOn() ? <ActionListener /> : null;
}

function ActionListener() {
  const router = useRouter();
  const engine = useEngineActions();
  const pathname = usePathname();
  const segments = useSegments();
  const params = useGlobalSearchParams();
  // Read through a ref when an action runs, so it always uses the newest router, engine and route.
  const where: RouteNow = { pathname, segments: [...segments], params };
  const deps = useRef({ router, engine, where: () => where });
  deps.current = { router, engine, where: () => where };
  useEffect(() => startDebugActions(() => deps.current), []);
  return null;
}
