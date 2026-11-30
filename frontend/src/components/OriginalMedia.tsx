"use client";

import type { Media } from "@swarsangam/shared";
import { useState } from "react";

export function OriginalMedia({ media, src }: { media: Media; src: string }) {
  const [failed, setFailed] = useState(false);

  return (
    <div>
      <div className="panel overflow-hidden">
        {media.has_video ? (
          <video
            src={src}
            controls
            preload="metadata"
            crossOrigin="anonymous"
            onError={() => setFailed(true)}
            className="aspect-video w-full bg-black object-contain"
          />
        ) : (
          <div className="p-8">
            <audio
              src={src}
              controls
              preload="metadata"
              crossOrigin="anonymous"
              onError={() => setFailed(true)}
              className="w-full"
            />
          </div>
        )}
      </div>
      {(failed || !media.browser_playable) && (
        <p role="alert" className="text-danger mt-3 text-sm">
          {failed ? "This browser could not play the file." : "This browser may not play this file."}{" "}
          The original is stored safely; H.264 video with AAC audio in an MP4 plays most reliably.
        </p>
      )}
    </div>
  );
}
