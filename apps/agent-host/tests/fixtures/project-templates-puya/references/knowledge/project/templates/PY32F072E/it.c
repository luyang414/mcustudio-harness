/* {{project}} interrupt handlers for {{device}}. */
#include "main.h"
#include "{{serial}}_it.h"

void NMI_Handler(void) {}
void HardFault_Handler(void) { while (1) {} }
void SVC_Handler(void) {}
void PendSV_Handler(void) {}
void SysTick_Handler(void) {}
