import React from 'react';
import { IconActionRow, ListRow, Sheet, Toggle } from '../ui';
import type { IconAction } from '../ui/IconActionRow';
import { entrySubtitle, type EntryMode } from '../subtitles/flow';
import { FIND_SUBTITLES } from '../../utils/subtitles/copy';
import { RELINK, notificationsCopy } from '../../constants/copy';

interface Props {
  visible: boolean;
  onClose: () => void;
  /** The file name, as the sheet's title. */
  title: string;
  /** Folder: left out until the download has a folder. */
  onOpenFolder?: () => void;
  /** Share: left out until there is a finished file to share. */
  onShare?: () => void;
  onCopyLink: () => void;
  /** Delete: opens the two-step Remove flow. */
  onDelete: () => void;
  /** Change link…: left out unless this download can take a new link. */
  onChangeLink?: () => void;
  limitText: string;
  onSpeedLimit: () => void;
  subtitles?: EntryMode;
  onFindSubtitles?: () => void;
  /** Show in notifications: left out unless the download is unfinished. */
  follow?: { on: boolean; onChange: (on: boolean) => void };
}

/** The link download's overflow menu, laid out like the torrent's: four quick actions, then the settings-like rows. */
export function DownloadMoreSheet({ visible, onClose, title, onOpenFolder, onShare, onCopyLink, onDelete, onChangeLink, limitText, onSpeedLimit, subtitles = 'hidden', onFindSubtitles, follow }: Props) {
  const actions: IconAction[] = [];
  if (onOpenFolder) actions.push({ key: 'folder', icon: 'folder', label: 'Folder', onPress: onOpenFolder });
  if (onShare) actions.push({ key: 'share', icon: 'share', label: 'Share', onPress: onShare });
  actions.push({ key: 'copy', icon: 'link', label: RELINK.copyLink, onPress: onCopyLink });
  actions.push({ key: 'delete', icon: 'trash', label: 'Delete', destructive: true, onPress: onDelete });
  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <IconActionRow actions={actions} />
      {onChangeLink ? <ListRow title="Change link…" icon="link" onPress={onChangeLink} /> : null}
      <ListRow title="Speed limit" value={limitText} icon="speed-limit" onPress={onSpeedLimit} accessibilityLabel={`Speed limit, ${limitText}. Opens the speed limit options.`} />
      {follow ? (
        <ListRow
          title={notificationsCopy.followTitle}
          subtitle={notificationsCopy.followBody}
          icon="bell"
          accessory={<Toggle value={follow.on} onValueChange={follow.onChange} accessibilityLabel={notificationsCopy.followTitle} />}
        />
      ) : null}
      {subtitles !== 'hidden' ? (
        <ListRow title={FIND_SUBTITLES} subtitle={entrySubtitle(subtitles)} icon="file-doc" disabled={subtitles !== 'enabled'} onPress={onFindSubtitles} />
      ) : null}
    </Sheet>
  );
}
