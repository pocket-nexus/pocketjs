<script setup lang="ts">
import { Lazy, Modal, Portal, View } from "@pocketjs/framework/vue-vapor/components";
import { ref } from "vue";

const guest = globalThis as any;
const open = ref(guest.initial);
guest.toggle = (value: boolean) => { open.value = value };
</script>

<template>
  <View class="relative w-full h-full">
    <Lazy v-if="guest.scene === 'flow'" :when="open" class="w-[120] h-[40]"><View class="w-full h-full" /></Lazy>
    <View :focusable="true" @press="guest.press('page')" class="w-[120] h-[40] bg-blue-600" />
    <View :focusable="true" @press="guest.press('edge')" class="absolute bottom-0 right-0 w-[120] h-[40] bg-red-600" />
    <Modal v-if="guest.scene === 'modal'" :open="open">
      <View :focusable="true" @press="guest.press('dialog')" class="w-[100] h-[36] bg-green-600" />
    </Modal>
    <Portal v-if="guest.scene === 'lazy'"><Lazy :when="open"><View class="absolute inset-0" /></Lazy></Portal>
    <View v-if="guest.scene === 'style'" class="absolute inset-0" :style="open ? { hitPass: 1 } : {}" />
  </View>
</template>
