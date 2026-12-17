import React, { useRef, useState } from "react";
import { ActionIcon, CloseButton, TextInput } from "@mantine/core";
import { IconSearch } from "@tabler/icons-react";
import { HOME_SEARCH_ID } from "./watch";
import styles from "./Home.module.css";

/**
 * The top bar's search on Home: titles (the rows give way to results) or a pasted link. Esc or × clears it and
 * brings the rows back. On phones it's an icon that expands over the bar.
 */
export const HomeSearch = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) => {
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange("");
    setExpanded(false);
    input.current?.blur();
  };
  return (
    <div
      className={styles.search}
      data-expanded={expanded || value ? "" : undefined}
    >
      <ActionIcon
        variant="subtle"
        color="gray"
        size={36}
        className={styles.searchToggle}
        aria-label="Search"
        onClick={() => {
          setExpanded(true);
          // The field is shown by this click's render
          requestAnimationFrame(() => input.current?.focus());
        }}
      >
        <IconSearch size={20} />
      </ActionIcon>
      <TextInput
        ref={input}
        id={HOME_SEARCH_ID}
        className={styles.searchField}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            clear();
          }
        }}
        onBlur={() => {
          if (!value) {
            setExpanded(false);
          }
        }}
        placeholder="Search movies, shows, anime or paste a link"
        aria-label="Search movies, shows and anime, or paste a link"
        leftSection={<IconSearch size={16} aria-hidden="true" />}
        rightSection={
          value ? (
            <CloseButton size="sm" aria-label="Clear search" onClick={clear} />
          ) : null
        }
        radius="xl"
        type="search"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
      />
    </div>
  );
};
