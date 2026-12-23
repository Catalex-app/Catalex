import { Trash2Icon } from "lucide-react";
import { useMemo } from "react";
import {
  SettingsEmptyState,
  SettingsIconAction,
  SettingsListItem,
} from "./settings-primitives";
import { useSettingsStore } from "@/stores/settings-store";
import {
  SPELLING_LANGUAGES,
  normalizeSpellingLanguage,
} from "@/lib/spelling/types";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { broadcastSettingsChanged } from "./solar-mode-effect";

export function SpellingSettings() {
  const spellingLanguage = useSettingsStore((s) => s.spellingLanguage);
  const spellingWords = useSettingsStore((s) => s.spellingWords);
  const sortedSpellingWords = useMemo(
    () => [...spellingWords].sort((left, right) => left.localeCompare(right)),
    [spellingWords],
  );

  return (
    <section aria-label="Spell Check settings">
      <SettingsGroup title="Language">
        <SettingsRow id="spelling-language" title="Spelling language">
          <SettingsDropdown
            ariaLabel="Spelling language"
            value={spellingLanguage}
            options={SPELLING_LANGUAGES}
            onChange={(value) => {
              useSettingsStore
                .getState()
                .setSpellingLanguage(normalizeSpellingLanguage(value));
              broadcastSettingsChanged();
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      <div
        data-settings-row-id="personal-dictionary"
        className="mt-4 scroll-mt-4"
      >
        <SettingsGroup title="Personal dictionary">
          {sortedSpellingWords.length ? (
            <ul aria-label="Added words" className="divide-y divide-border/45">
              {sortedSpellingWords.map((word) => (
                <li key={word} className="text-sm">
                  <SettingsListItem
                    title={word}
                    action={
                      <SettingsIconAction
                        className="hover:text-destructive"
                        title={`Remove ${word}`}
                        onClick={() => {
                          useSettingsStore.getState().removeSpellingWord(word);
                          broadcastSettingsChanged();
                        }}
                      >
                        <Trash2Icon />
                      </SettingsIconAction>
                    }
                  />
                </li>
              ))}
            </ul>
          ) : (
            <SettingsEmptyState>No added words</SettingsEmptyState>
          )}
        </SettingsGroup>
      </div>
    </section>
  );
}
