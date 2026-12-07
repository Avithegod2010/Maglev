import React from 'react';
import { Pressable } from 'react-native';
import { useDebugButton } from '../../utils/debug/debugControls';
import { debugActionsOn } from '../../utils/debug/uiTrace';

interface PressProps {
  'aria-label'?: string;
  accessibilityLabel?: string;
  disabled?: boolean | null;
  onPress?: ((...a: never[]) => void) | null;
}

/**
 * Wraps a bare pressable (react-native's or gesture-handler's) so a debug action can press it by its accessibility
 * label: the tab bar and the browser's top bar use the bare ones. In the released app and in a build with hooks off it
 * returns the component itself, so nothing is added.
 */
export function withDebugPress<T extends React.ComponentType<any>>(Base: T): T {
  if (!debugActionsOn()) return Base;
  const Reporting = React.forwardRef<unknown, PressProps>(function Reporting(props, ref) {
    useDebugButton(props['aria-label'] ?? props.accessibilityLabel ?? '', props.disabled ? undefined : (props.onPress as (() => void) | null | undefined) ?? undefined);
    return React.createElement(Base, { ...props, ref });
  });
  return Reporting as unknown as T;
}

export const DebugPressable = withDebugPress(Pressable);
