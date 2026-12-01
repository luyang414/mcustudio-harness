/* {{project}} HAL module selection. */
#ifndef __{{device}}_HAL_CONF_H
#define __{{device}}_HAL_CONF_H

#ifdef __cplusplus
extern "C" {
#endif

#define HSI_VALUE 8000000U
#define HSE_VALUE 24000000U
#define HSE_STARTUP_TIMEOUT 200U
#define LSI_VALUE 32768U
#define LSE_VALUE 32768U
#define LSE_STARTUP_TIMEOUT 5000U
#define VDD_VALUE 3300U
#define PRIORITY_HIGHEST 0U
#define PRIORITY_HIGH 1U
#define PRIORITY_LOW 2U
#define PRIORITY_LOWEST 3U
#define TICK_INT_PRIORITY PRIORITY_LOWEST
#define USE_RTOS 0U
#define PREFETCH_ENABLE 0U

#ifdef USE_FULL_ASSERT
void assert_failed(uint8_t *file, uint32_t line);
#define assert_param(expr) ((expr) ? (void)0U : assert_failed((uint8_t *)__FILE__, __LINE__))
#else
#define assert_param(expr) ((void)0U)
#endif
#define HAL_MODULE_ENABLED
#define HAL_RCC_MODULE_ENABLED
#define HAL_CORTEX_MODULE_ENABLED
#define HAL_DMA_MODULE_ENABLED
#define HAL_FLASH_MODULE_ENABLED
#define HAL_GPIO_MODULE_ENABLED
#define HAL_PWR_MODULE_ENABLED

#include "py32f0xx_hal.h"
#include "py32f072e_hal_rcc.h"
#include "py32f072e_hal_cortex.h"
#include "py32f072e_hal_dma.h"
#include "py32f072e_hal_flash.h"
#include "py32f072e_hal_gpio.h"
#include "py32f072e_hal_pwr.h"

#ifdef __cplusplus
}
#endif

#endif
