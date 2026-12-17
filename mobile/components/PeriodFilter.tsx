/**
 * PeriodFilter
 *
 * Botão + janela "Selecionar período". Um só seletor para Vendas, Início, Despesas e Perdas de estoque:
 * atalhos (Hoje, Ontem, 7, 15 e 30 dias, este mês, 2, 3 e 6 meses, este ano) e "Escolher datas" no calendário.
 *
 * O que cada escolha vale em datas está em `utils/periodRange.ts` (`periodDates`); o estado, no hook `usePeriodFilter`.
 * "Escolher datas" só aparece quando a tela passa `onCustomRange` (o hook já passa). O relatório de vendas, que tem o
 * calendário dele na própria página, usa `options` com um item "custom" e não passa `onCustomRange`: continua igual.
 */

import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import BottomSheet from '@/components/ui/BottomSheet';
import DateRangeFields from '@/components/ui/DateRangeFields';
import {
  customRangeShortText, customRangeText, PERIOD_LABELS,
  type CustomRange, type PeriodKey,
} from '@/utils/periodRange';

export type PeriodFilterValue = PeriodKey;

export interface PeriodOption {
  value: string;
  label: string;
  shortLabel: string;
  description: string;
}

/** Os períodos prontos, na ordem em que aparecem na janela: primeiro dias, depois meses. */
export const PERIOD_OPTIONS: PeriodOption[] = [
  { value: 'today', label: PERIOD_LABELS.today, shortLabel: 'Hoje', description: 'Só o dia de hoje' },
  { value: 'yesterday', label: PERIOD_LABELS.yesterday, shortLabel: 'Ontem', description: 'Só o dia de ontem' },
  { value: 'last_7_days', label: PERIOD_LABELS.last_7_days, shortLabel: '7 dias', description: 'Os últimos 7 dias, contando hoje' },
  { value: 'last_15_days', label: PERIOD_LABELS.last_15_days, shortLabel: '15 dias', description: 'Os últimos 15 dias, contando hoje' },
  { value: 'last_30_days', label: PERIOD_LABELS.last_30_days, shortLabel: '30 dias', description: 'Os últimos 30 dias corridos' },
  { value: 'this_month', label: PERIOD_LABELS.this_month, shortLabel: 'Este Mês', description: 'Desde o 1º dia do mês atual' },
  { value: 'last_2_months', label: PERIOD_LABELS.last_2_months, shortLabel: '2 meses', description: 'Os últimos 2 meses' },
  { value: 'last_3_months', label: PERIOD_LABELS.last_3_months, shortLabel: '3 meses', description: 'Os últimos 3 meses' },
  { value: 'last_6_months', label: PERIOD_LABELS.last_6_months, shortLabel: '6 meses', description: 'Os últimos 6 meses' },
  { value: 'this_year', label: PERIOD_LABELS.this_year, shortLabel: 'Este Ano', description: 'Desde 1º de janeiro' },
];

const CUSTOM_OPTION: PeriodOption = {
  value: 'custom', label: 'Escolher datas', shortLabel: 'Datas', description: 'De uma data até outra, a que você escolher',
};

/** Lista do relatório de vendas: os mesmos períodos mais "Escolher datas", que ele resolve com o calendário da própria página. */
export const SALES_REPORT_PERIOD_OPTIONS: PeriodOption[] = [...PERIOD_OPTIONS, CUSTOM_OPTION];

interface PeriodFilterProps {
  value: PeriodFilterValue;
  onChange: (value: PeriodFilterValue) => void;
  /** Datas já escolhidas em "Escolher datas" (aparecem no botão e voltam preenchidas no calendário). */
  customRange?: CustomRange | null;
  /** Liga o "Escolher datas" dentro da janela: recebe as duas datas (AAAA-MM-DD) já conferidas. */
  onCustomRange?: (range: CustomRange) => void;
  compact?: boolean;
  /** Lista própria de períodos (padrão: PERIOD_OPTIONS). */
  options?: PeriodOption[];
}

export default function PeriodFilter({
  value,
  onChange,
  customRange,
  onCustomRange,
  compact = false,
  options = PERIOD_OPTIONS,
}: PeriodFilterProps) {
  const brandingColors = useBrandingColors();
  const [modalVisible, setModalVisible] = useState(false);

  const ownCustom = !!onCustomRange;                       // o calendário está dentro da janela
  const shown = ownCustom ? options.filter((o) => o.value !== 'custom') : options;
  const customActive = ownCustom && value === 'custom';

  const selectedOption = options.find((opt) => opt.value === value);
  const triggerText = customActive
    ? (compact ? customRangeShortText(customRange) : customRangeText(customRange)) || 'Escolher datas'
    : (compact ? selectedOption?.shortLabel : selectedOption?.label);

  const closeModal = () => setModalVisible(false);

  const handleSelect = (optionValue: string) => {
    onChange(optionValue as PeriodFilterValue);
    closeModal();
  };

  const handleCustom = (start: string, end: string) => {
    onCustomRange?.({ start, end });
    closeModal();
  };

  return (
    <>
      <TouchableOpacity
        style={[styles.trigger, compact && styles.triggerCompact, { backgroundColor: brandingColors.primary + '15', borderColor: brandingColors.primary + '40' }]}
        onPress={() => setModalVisible(true)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={`Período: ${triggerText ?? ''}. Tocar para mudar`}
        testID="period-filter-trigger"
      >
        <Ionicons
          name="calendar-outline"
          size={compact ? 16 : 18}
          color={brandingColors.primary}
        />
        <Text style={[styles.triggerText, compact && styles.triggerTextCompact, { color: brandingColors.primary }]} numberOfLines={1}>
          {triggerText}
        </Text>
        <Ionicons
          name="chevron-down"
          size={compact ? 14 : 16}
          color={Colors.light.textSecondary}
        />
      </TouchableOpacity>

      <BottomSheet
        visible={modalVisible}
        onDismiss={closeModal}
        title="Selecionar período"
        subtitle="Escolha de quando mostrar os números"
        icon="calendar-outline"
      >
        <View style={styles.grid} testID="period-filter-options">
          {shown.map((option) => {
            const isSelected = option.value === value;
            return (
              <TouchableOpacity
                key={option.value}
                style={[
                  styles.chip,
                  isSelected && { backgroundColor: brandingColors.primary + '12', borderColor: brandingColors.primary + '66' },
                ]}
                onPress={() => handleSelect(option.value)}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityHint={option.description}
                testID={`period-option-${option.value}`}
              >
                <Text
                  style={[styles.chipLabel, isSelected && { color: brandingColors.primary, fontWeight: '700' }]}
                  numberOfLines={2}
                >
                  {option.label}
                </Text>
                {isSelected && (
                  <View style={[styles.checkIcon, { backgroundColor: brandingColors.primary }]}>
                    <Ionicons name="checkmark" size={14} color={Colors.light.white} />
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </View>

        {ownCustom && (
          <View style={styles.customBox} testID="period-filter-custom">
            <View style={styles.customHead}>
              <Ionicons name="calendar-number-outline" size={18} color={customActive ? brandingColors.primary : Colors.light.textSecondary} />
              <Text style={[styles.customTitle, customActive && { color: brandingColors.primary }]}>Escolher datas</Text>
            </View>
            <Text style={styles.customHelp}>De uma data até outra, a que você escolher (no máximo 1 ano).</Text>
            <DateRangeFields
              key={`${customRange?.start ?? ''}:${customRange?.end ?? ''}`}
              start={customRange?.start}
              end={customRange?.end}
              applyLabel="Ver este período"
              onApply={handleCustom}
            />
          </View>
        )}
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  // Botão que abre a janela
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    gap: 8,
    borderWidth: 1,
  },
  triggerCompact: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    gap: 4,
  },
  triggerText: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  triggerTextCompact: {
    fontSize: 12,
  },

  // Atalhos: duas colunas, cada um com o nome inteiro ("Últimos 7 dias")
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    flexGrow: 1,
    flexBasis: '47%',
    minWidth: 0,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
  },
  chipLabel: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '500',
    color: Colors.light.text,
  },
  checkIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    justifyContent: 'center',
    alignItems: 'center',
  },

  // Escolher datas
  customBox: {
    marginTop: 16,
    gap: 6,
  },
  customHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.light.text,
  },
  customHelp: {
    fontSize: 13,
    color: Colors.light.textSecondary,
    marginBottom: 4,
  },
});
