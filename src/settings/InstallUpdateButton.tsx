// The Install button in Attunement › About (computer and phone pages alike).
// With downloads still coming down it asks first: installing restarts TBV, and
// they carry on where they stopped only if the site allows it.

import { useState } from "react";
import type { UpdateInfo } from "../api/types";
import { isActiveDownload, useDownloads } from "../browse/browserDownloads";
import { ConfirmDialog } from "../components/ConfirmDialog";

export function InstallUpdateButton({ info, install, label }: { info: UpdateInfo; install: (info: UpdateInfo) => void; label: string }) {
  const running = useDownloads().filter(isActiveDownload).length;
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => (running ? setAsking(true) : install(info))}>
        {info.failedBefore ? "Try again" : label}
      </button>
      {asking && (
        <ConfirmDialog
          title="Install while downloading?"
          body={`${running === 1 ? "A download is" : `${running} downloads are`} still coming down. Installing restarts TBV, which stops ${running === 1 ? "it" : "them"}. TBV's own downloads carry on from where they stopped when it opens again; downloads from a page start again from the beginning.`}
          confirm="Install now"
          cancel="Wait"
          onConfirm={() => {
            setAsking(false);
            install(info);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
