// A composable built from another one. A generic composable is used with two types.
import { computed, ref } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

function useToggle(initial: boolean) {
  const on = ref(initial);
  const toggle = (): boolean => {
    on.value = !on.value;
    return on.value;
  };
  return [on, toggle] as const;
}

function useCycle<T>(first: T, rest: T[]) {
  const values = [first, ...rest];
  const index = ref<i32>(0);
  const current = computed(() => values[index.value] ?? first);
  const next = (): void => {
    index.value = (index.value + 1) % values.length;
  };
  return { current, next };
}

function useTheme() {
  const [dark, toggleDark] = useToggle(false);
  const accent = useCycle("red", ["blue"]);
  const text = computed(() => `${dark.value ? "dark" : "light"} ${accent.current.value}`);
  return { text, toggleDark, nextAccent: accent.next };
}

const theme = useTheme();
const size = useCycle<i32>(8, [16, 32]);

export function case_initial(): string {
  return `${theme.text.value} ${size.current.value}`;
}

export function case_toggle(): string {
  const dark = theme.toggleDark();
  return `${dark} ${theme.text.value}`;
}

export function case_cycle(): string {
  theme.nextAccent();
  size.next();
  size.next();
  return `${theme.text.value} ${size.current.value}`;
}
