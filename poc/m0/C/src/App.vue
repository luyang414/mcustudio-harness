<script setup lang="ts">
import buttonStyles from './styles/vendor/primitives/Button.module.css'

const tokens = ['--dsw-alias-label-primary', '--dsw-alias-bg-base', '--dsw-radius-md']
</script>

<template>
  <main class="page">
    <h1 class="title">McuStudio Harness</h1>
    <p id="token-probe" class="probe">样式资产复用验证</p>
    <button :class="buttonStyles.button" type="button">Primary action</button>
    <ul class="tokens">
      <li v-for="token in tokens" :key="token">{{ token }}</li>
    </ul>
  </main>
</template>
