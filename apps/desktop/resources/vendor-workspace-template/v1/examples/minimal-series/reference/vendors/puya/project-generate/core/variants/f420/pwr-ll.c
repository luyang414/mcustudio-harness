/**
  ******************************************************************************
  * @file    pwr.c
  * @brief   This file provides code for the configuration
  *          of all used PWR.
  ******************************************************************************
  * @attention
  *
  * <h2><center>&copy; Copyright (c) 2026 Puya Semiconductor Co.
  * All rights reserved.</center></h2>
  *
  * This software component is licensed by Puya under BSD 3-Clause license,
  * the License ; You may not use this file except in compliance with the
  * License.You may obtain a copy of the License at:
  *                        opensource.org/licenses/BSD-3-Clause
  *
  ******************************************************************************
  * @attention
  *
  * <h2><center>&copy; Copyright (c) 2016 STMicroelectronics.
  * All rights reserved.</center></h2>
  *
  * This software component is licensed by ST under BSD 3-Clause license
  * the "License"; You may not use this file except in compliance with the
  * License. You may obtain a copy of the License at:
  *                        opensource.org/licenses/BSD-3-Clause
  *
  ******************************************************************************
  */

/* Includes ------------------------------------------------------------------*/
#include "pwr.h"

/* Private typedef -----------------------------------------------------------*/

/* Private define ------------------------------------------------------------*/

/* Private macro -------------------------------------------------------------*/

/* Public variables ---------------------------------------------------------*/

/* Private variables ---------------------------------------------------------*/

/* Private function prototypes -----------------------------------------------*/

/* External variables --------------------------------------------------------*/

/***************************************
 * @brief PWR Init (LL)
 * PWR power control: MR voltage mode / STOP+STANDBY wake-up timing / wake-up pins
 **************************************/
void Studio_PWR_Init(void)
{

  LL_APB_GRP4_EnableClock(LL_APB_GRP4_PERIPH_PWR);
  /* Enable access to the backup domain (RTC/TAMP registers) */
  LL_PWR_EnableBkUpAccess();

  LL_PWR_SetStopWakeUpHSIOnMode(LL_PWR_STOPWAKEUP_HSION_AFTER_MR);

}

