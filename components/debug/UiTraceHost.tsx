import { useCallback, useEffect } from 'react';
import { useFocusEffect, useGlobalSearchParams, useSegments } from 'expo-router';
import { startKeyboardTrace, uiTrace, uiTraceOn } from '../../utils/debug/uiTrace';

/**
 * Feeds the current route to the debug trace. Rendered once, by the root layout; in any build below debug level 2 it
 * renders nothing and runs no hooks, so the released app does no work for it.
 */
export function UiTraceHost() {
  return uiTraceOn() ? <RouteTrace /> : null;
}

/**
 * Reports a screen's title to the trace when the screen is shown. Rendered by Screen only in level 2 builds, because it
 * needs the navigator and so must not run anywhere that has none.
 */
export function ScreenTitleTrace({ title }: { title?: string }) {
  const route = '/' + useSegments().join('/');
  useFocusEffect(
    useCallback(() => {
      uiTrace().setTitle(title, route);
    }, [title, route]),
  );
  return null;
}

function RouteTrace() {
  // Segments are the route pattern (/torrent/[id]) with no ids in it, which the pathname would carry.
  const route = '/' + useSegments().join('/');
  const params = useGlobalSearchParams();
  const paramsKey = JSON.stringify(params);
  useEffect(() => startKeyboardTrace(), []);
  useEffect(() => {
    uiTrace().setRoute(route, params);
    // params is read through paramsKey so a new object with the same values is not a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, paramsKey]);
  return null;
}
