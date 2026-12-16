import { mount } from "@pocketjs/framework/solid";
import { AuxiliaryPortal, AuxiliarySurface, Lazy, Modal, Portal, View } from "@pocketjs/framework/solid/components";
import { BTN } from "@pocketjs/framework/input";
import { createSignal, Show } from "solid-js";
import { ClassicButton, ClassicSelection } from "../../../framework/src/classic.ts";
import { TextField } from "../../../framework/src/osk.tsx";
import { createClock, createHud, createInput, createPackStore, createStage, createTexturePool } from "../../../framework/src/game2d/index.ts";

const guest = globalThis as any;
const [open, setOpen] = createSignal<boolean>(guest.initial);
guest.toggle = setOpen;
const Page = () => <View focusable onPress={() => guest.press("page")} class="w-[120] h-[40] bg-blue-600" />;
const Field = () => <TextField value={() => ""} onInput={() => guest.press("text")} ref={api => guest.keyboard = api} />;

function Overlay() {
  switch (guest.scene) {
    case "modal":
      return <Modal open={open}>
        <View focusable onPress={() => guest.press("dialog")} class="w-[100] h-[36] bg-green-600" />
      </Modal>;
    case "field":
      return <Modal open={open}><Field /></Modal>;
    case "classic":
      return <>
        <ClassicButton label="Open" class="absolute left-0 top-[60]" style={{ width: 100, height: 36 }} onPress={() => guest.press("open")} />
        <Modal open={open}>
          <ClassicButton label="Done" style={{ width: 100, height: 36 }} onPress={() => guest.press("dialog")} />
        </Modal>
      </>;
    case "unmount":
      return <Show when={open()}><Field /></Show>;
    case "getter":
      return Portal({ get children() { return open() ? <View class="absolute inset-0" /> : null; } });
    case "show":
      return <Portal><Show when={open()}><View class="absolute inset-0" /></Show></Portal>;
    case "lazy":
      return <Portal><Lazy when={open}>{() => <View class="absolute inset-0" />}</Lazy></Portal>;
    case "selection":
      return <ClassicSelection active={open()} ring />;
    case "style":
      return <View class="absolute inset-0" style={open() ? { hitPass: 1 } : {}} />;
    case "game": {
      const size = { width: 480, height: 272 };
      const stage = createStage({ ...size, rects: 1, texts: 1, images: 1, tex: createTexturePool(createPackStore(null), 50000) });
      const hud = createHud({ ...size, clock: createClock(), input: createInput(), over: stage.gfx, confirm: BTN.CIRCLE, back: BTN.CROSS });
      return <><stage.View /><hud.View /></>;
    }
  }
}

mount(() => guest.scene === "auxiliary"
  ? <View>
      <AuxiliarySurface><Page /></AuxiliarySurface>
      <AuxiliaryPortal><Show when={open()}><View class="absolute inset-0" /></Show></AuxiliaryPortal>
    </View>
  : <View class="relative w-full h-full">
      <Page />
      <View focusable class="absolute bottom-0 right-0 w-[120] h-[40] bg-red-600" onPress={() => guest.press("edge")} />
      <Overlay />
    </View>);
