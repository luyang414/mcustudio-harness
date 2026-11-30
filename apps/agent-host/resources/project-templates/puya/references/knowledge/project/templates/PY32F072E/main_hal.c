/* {{project}} HAL entry for {{vendor}} {{device}}. */
#include "main.h"

static void APP_SystemClockConfig(void);

void APP_ErrorHandler(void)
{
  while (1) {}
}

int main(void)
{
  HAL_Init();
  APP_SystemClockConfig();
  while (1) {}
}

static void APP_SystemClockConfig(void)
{
  RCC_OscInitTypeDef oscillator = {0};
  RCC_ClkInitTypeDef clock = {0};
  oscillator.OscillatorType = RCC_OSCILLATORTYPE_HSI;
  oscillator.HSIState = RCC_HSI_ON;
  oscillator.HSICalibrationValue = RCC_HSICALIBRATION_8MHz;
  oscillator.PLL.PLLState = RCC_PLL_OFF;
  if (HAL_RCC_OscConfig(&oscillator) != HAL_OK) APP_ErrorHandler();
  clock.ClockType = RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_PCLK1;
  clock.SYSCLKSource = RCC_SYSCLKSOURCE_HSISYS;
  clock.AHBCLKDivider = RCC_SYSCLK_DIV1;
  clock.APB1CLKDivider = RCC_HCLK_DIV1;
  if (HAL_RCC_ClockConfig(&clock, FLASH_LATENCY_0) != HAL_OK) APP_ErrorHandler();
}
