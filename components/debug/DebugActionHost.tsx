import { useEffect, useRef } from 'react';
import { useRouter } from 'expo-router';
import { useEngineActions } from '../../context/EngineContext';
import { startDebugActions } from '../../utils/debug/debugActions';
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
  // Read through a ref when an action runs, so it always uses the newest router and engine.
  const deps = useRef({ router, engine });
  deps.current = { router, engine };
  useEffect(() => startDebugActions(() => deps.current), []);
  return null;
}
