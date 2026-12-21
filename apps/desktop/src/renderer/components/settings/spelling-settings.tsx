import { Trash2Icon } from "lucide-react";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/stores/settings-store";
import {
  SPELLING_LANGUAGES,
  normalizeSpellingLanguage,
} from "@/lib/spelling/types";
import { SettingsDropdown } from "./settings-dropdown";
import { SettingsGroup, SettingsRow } from "./settings-layout";
import { SettingsSwitch } from "./settings-switch";
import { broadcastSettingsChanged } from "./solar-mode-effect";

export function SpellingSettings() {
  const spellCheck = useSettingsStore((s) => s.spellCheck);
  const spellingLanguage = useSettingsStore((s) => s.spellingLanguage);
  const spellingWords = useSettingsStore((s) => s.spellingWords);
  const sortedSpellingWords = useMemo(
    () => [...spellingWords].sort((left, right) => left.localeCompare(right)),
    [spellingWords],
  );

  return (
    <section aria-label="Spell Check settings">
      <SettingsRow id="spelling-enabled" title="Spell Check">
        <SettingsSwitch
          checked={spellCheck}
          label="Spell Check"
          onCheckedChange={(enabled) => {
            useSettingsStore.getState().setSpellCheck(enabled);
            broadcastSettingsChanged();
          }}
        />
      </SettingsRow>
      <SettingsRow id="spelling-language" title="Spelling Language">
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
      <div data-settings-row-id="personal-dictionary" className="scroll-mt-4">
        <SettingsGroup title="Personal Dictionary">
          {sortedSpellingWords.length ? (
            <ul aria-label="Added words" className="divide-y divide-border/45">
              {sortedSpellingWords.map((word) => (
                <li
                  key={word}
                  className="flex min-h-9 items-center justify-between gap-3 py-1.5 text-sm"
                >
                  <span className="wrap-anywhere min-w-0">{word}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="text-muted-foreground hover:text-destructive focus-visible:ring-1 focus-visible:ring-ring"
                    aria-label={`Remove ${word}`}
                    onClick={() => {
                      useSettingsStore.getState().removeSpellingWord(word);
                      broadcastSettingsChanged();
                    }}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="py-3 text-muted-foreground text-sm">No added words</p>
          )}
        </SettingsGroup>
      </div>
    </section>
  );
}
