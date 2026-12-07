  /* Reset of all peripherals, Initializes the Flash interface and the Systick. */
  LL_APB_GRP4_EnableClock(LL_APB_GRP4_PERIPH_SYSCFG);
  LL_APB_GRP4_EnableClock(LL_APB_GRP4_PERIPH_PWR);

  /* PRIGROUP 4 selects three pre-emption bits on this device. */
  NVIC_SetPriorityGrouping(4U);
  LL_PWR_EnableBkUpAccess();
