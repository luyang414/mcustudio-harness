/* {{project}} - {{vendor}} {{device}} project header. */
#ifndef __MAIN_H
#define __MAIN_H

#ifdef __cplusplus
extern "C" {
#endif

#if defined(USE_HAL_DRIVER)
#include "py32f0xx_hal.h"
#elif defined(USE_FULL_LL_DRIVER)
#include "py32f072e_ll_rcc.h"
#include "py32f072e_ll_bus.h"
#include "py32f072e_ll_system.h"
#include "py32f072e_ll_cortex.h"
#include "py32f072e_ll_utils.h"
#include "py32f072e_ll_pwr.h"
#include "py32f072e_ll_dma.h"
#include "py32f072e_ll_gpio.h"
#else
#error "Define USE_HAL_DRIVER or USE_FULL_LL_DRIVER"
#endif

void APP_ErrorHandler(void);

#ifdef __cplusplus
}
#endif

#endif
