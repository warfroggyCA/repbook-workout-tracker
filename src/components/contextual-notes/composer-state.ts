"use client";

import { createContext } from "react";

/** Background workout updates must leave the open composer in place. */
export const NoteComposerOpen = createContext(false);
