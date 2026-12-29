/**
 * Relatório de Vendas
 * Análise completa de vendas, lucro, margem e breakdown
 */
import { useState, useCallback } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, TouchableOpacity, Platform } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import { useQuery } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Print from 'expo-print';
import { shareAsync } from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';

import useBackToList from '@/hooks/useBackToList';
import {
  getSalesReport,
  openSalesReportPdfWeb,
  PeriodFilter as PeriodFilterType,
  type TopProduct,
} from '@/services/reportService';
import { getSales } from '@/services/saleService';
import { getSalesCategoryItems } from '@/services/reportService';
import type { CategoryItemSales } from '@/services/reportService';
import { formatCurrency, formatPercent } from '@/utils/format';
import { Colors, theme, VALUE_COLORS } from '@/constants/Colors';
import PeriodFilter, { SALES_REPORT_PERIOD_OPTIONS } from '@/components/PeriodFilter';
import DateRangeFields from '@/components/ui/DateRangeFields';
import { isoToBr } from '@/utils/periodRange';
import { plural } from '@/utils/plural';
import { sellerLine } from '@/utils/sellerLine';
import { FIADO_REPORT_NOTE, fiadoSituationText } from '@/utils/fiadoLabel';
import type { PeriodFilterValue } from '@/components/PeriodFilter';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import PageHeader from '@/components/layout/PageHeader';
import { useBrandingColors, useBrandingStore } from '@/store/brandingStore';

import { Money } from '@/components/ui/PriceDisplay';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import { dateToIso } from '@/utils/dateBr';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { parseApiDate } from '@/utils/format';
/** Texto do usuário dentro do HTML do PDF. */
const escapeHtml = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export default function SalesReportScreen() {
  const desktopContent = useDesktopContentStyle();
  const { goBack } = useBackToList('/(tabs)/more');
  const router = useRouter();
  const brandingColors = useBrandingColors();
  const storeName = useBrandingStore((s) => s.branding.name);
  const [period, setPeriod] = useState<PeriodFilterType>('this_month');
  // "Escolher datas": de uma data a outra (AAAA-MM-DD), só vale depois de a pessoa tocar em "Ver relatório"
  const [customRange, setCustomRange] = useState<{ start: string; end: string } | null>(null);
  const activeRange = period === 'custom' ? customRange : null;
  const [isExporting, setIsExporting] = useState(false);
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [showErrorDialog, setShowErrorDialog] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const headerOpacity  = useSharedValue(0);
  const headerScale    = useSharedValue(0.94);
  const contentOpacity = useSharedValue(0);
  const contentTransY  = useSharedValue(24);

  const { data: report, isLoading, refetch } = useQuery({
    queryKey: ['sales-report', period, activeRange?.start, activeRange?.end],
    queryFn: () => getSalesReport(period, activeRange),
    enabled: period !== 'custom' || !!customRange,
  });

  const periodLabels: Record<PeriodFilterType, string> = {
    'custom': customRange ? (customRange.start === customRange.end ? `Dia ${isoToBr(customRange.start)}` : `De ${isoToBr(customRange.start)} a ${isoToBr(customRange.end)}`) : 'Datas escolhidas',
    'today': 'Hoje',
    'yesterday': 'Ontem',
    'last_7_days': 'Últimos 7 Dias',
    'last_15_days': 'Últimos 15 Dias',
    'this_month': 'Este Mês',
    'last_30_days': 'Últimos 30 Dias',
    'last_2_months': 'Últimos 2 Meses',
    'last_3_months': 'Últimos 3 Meses',
    'last_6_months': 'Últimos 6 Meses',
    'this_year': 'Este Ano',
  };

  const paymentLabels: Record<string, string> = {
    'cash': 'Dinheiro',
    'credit_card': 'Cartão de Crédito',
    'debit_card': 'Cartão de Débito',
    'pix': 'PIX',
    'bank_transfer': 'Transferência',
    'installments': 'Parcelado',
    'on_account': 'Crediário',
    'loyalty_points': 'Pontos',
    'voucher': 'Vale-compras',
    'exchange_credit': 'Peça devolvida na troca',
  };

  const getVariantLabel = (product: TopProduct): string | null => {
    if (product.variant_label && product.variant_label.trim().length > 0) {
      return product.variant_label;
    }

    const pieces = [product.variant_color, product.variant_size].filter(
      (value): value is string => Boolean(value && value.trim().length > 0)
    );

    return pieces.length > 0 ? pieces.join(' • ') : null;
  };


  const WEEKDAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
  const dayLabel = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const monthLabel = (key: string) => `${key.slice(5, 7)}/${key.slice(0, 4)}`;
  const daily = report?.daily ?? [];
  const dayBarsByMonth = daily.length > 62;
  const dayBars: { key: string; label: string; revenue: number; sales: number }[] = (() => {
    if (!dayBarsByMonth) return daily.map((d) => ({ key: d.date, label: dayLabel(d.date), revenue: d.revenue, sales: d.sales }));
    const byMonth = new Map<string, { revenue: number; sales: number }>();
    daily.forEach((d) => {
      const k = d.date.slice(0, 7);
      const cur = byMonth.get(k) || { revenue: 0, sales: 0 };
      byMonth.set(k, { revenue: cur.revenue + d.revenue, sales: cur.sales + d.sales });
    });
    return Array.from(byMonth.entries()).map(([k, v]) => ({ key: k, label: monthLabel(k), revenue: v.revenue, sales: v.sales }));
  })();
  const dayBarsMax = Math.max(1, ...dayBars.map((d) => d.revenue));
  const bestDay = dayBars.length > 0 ? dayBars.reduce((a, b) => (b.revenue > a.revenue ? b : a)) : null;
  const bestDayKey = bestDay?.key;
  const weekdayRows = report?.by_weekday ?? [];
  const weekdayMax = Math.max(1, ...weekdayRows.map((w) => w.revenue));
  const bestWeekday = weekdayRows.length > 0 ? weekdayRows.reduce((a, b) => (b.revenue > a.revenue ? b : a)).weekday : -1;
  const daysLabel = report?.comparison?.previous_start && report?.comparison?.previous_end
    ? `${Math.round((new Date(report.comparison.previous_end).getTime() - new Date(report.comparison.previous_start).getTime()) / 86400000) + 1} dias`
    : 'dias';

  const headerAnimStyle  = useAnimatedStyle(() => ({
    opacity: headerOpacity.value,
    transform: [{ scale: headerScale.value }],
  }));
  const contentAnimStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: contentTransY.value }],
  }));

  useFocusEffect(
    useCallback(() => {
      headerOpacity.value  = 0;
      headerScale.value    = 0.94;
      contentOpacity.value = 0;
      contentTransY.value  = 24;

      headerOpacity.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.quad) });
      headerScale.value   = withSpring(1, { damping: 16, stiffness: 200 });
      const t = setTimeout(() => {
        contentOpacity.value = withTiming(1, { duration: 340 });
        contentTransY.value  = withSpring(0, { damping: 18, stiffness: 200 });
      }, 140);
      return () => clearTimeout(t);
    }, [])
  );

  /**
   * Gerar HTML para PDF
   */
  const generateHTMLContent = () => {
    if (!report) return '';

    const currentDate = new Date().toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

    const paymentRows = report.payment_breakdown
      .map(
        (item) => `
        <tr>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb;">${
            paymentLabels[item.method] || item.method
          }${
            fiadoSituationText(item.fiado, formatCurrency)
              ? `<div style="font-size: 11px; color: #6b7280; margin-top: 2px;">${fiadoSituationText(item.fiado, formatCurrency)}</div>`
              : ''
          }</td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: center;">${
            item.count || ''
          }</td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; font-weight: 600;">${formatCurrency(
            item.total
          )}</td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; color: #6366f1;">${item.percentage.toFixed(
            1
          )}%</td>
        </tr>
      `
      )
      .join('');

    const productRows = report.top_products
      .map(
        (product, index) => `
        <tr>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; width: 40px; text-align: center;">
            <div style="background: #eef2ff; color: #6366f1; width: 32px; height: 32px; border-radius: 16px; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 14px; margin: 0 auto;">#${index + 1}</div>
          </td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb;">
            <div style="font-weight: 600; color: #1f2937; margin-bottom: 4px;">${
              product.product_name
            }</div>
            <div style="font-size: 12px; color: #4b5563; margin-bottom: 4px;">
              ${getVariantLabel(product) || 'Variação padrão'}${product.variant_sku ? ` • Código: ${product.variant_sku}` : ''}
            </div>
            <div style="font-size: 12px; color: #6b7280;">${
              product.quantity_sold
            } unidades • Margem de lucro: ${formatPercent(product.margin, 1)}</div>
          </td>
          <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right;">
            <div style="font-weight: 700; color: #1f2937; margin-bottom: 4px;">${formatCurrency(
              product.revenue
            )}</div>
            <div style="font-size: 12px; color: #10b981; font-weight: 600;">+${formatCurrency(
              product.profit
            )}</div>
          </td>
        </tr>
      `
      )
      .join('');

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <style>
          @page {
            margin: 120px 40px 80px 40px;
          }
          
          * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
          }
          
          body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
            color: #1f2937;
            background: #fff;
          }
          
          .header {
            text-align: center;
            margin-bottom: 24px;
            padding: 20px 40px;
            background: #fff;
            border-bottom: 3px solid #6366f1;
          }
          .logo {
            font-size: 28px;
            font-weight: 800;
            color: #6366f1;
            margin-bottom: 8px;
          }
          .report-title {
            font-size: 20px;
            font-weight: 600;
            color: #4b5563;
          }
          .period {
            font-size: 14px;
            color: #6b7280;
            margin-top: 8px;
          }
          .date {
            font-size: 12px;
            color: #9ca3af;
            margin-top: 4px;
          }
          .metrics {
            display: grid;
            grid-template-columns: repeat(2, 1fr);
            gap: 20px;
            margin-bottom: 40px;
          }
          .metric-card {
            background: linear-gradient(135deg, ${brandingColors.primary} 0%, ${brandingColors.secondary} 100%);
            padding: 24px;
            border-radius: 12px;
            color: #fff;
          }
          .metric-card.secondary {
            background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%);
          }
          .metric-label {
            font-size: 13px;
            opacity: 0.9;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            margin-bottom: 8px;
          }
          .metric-value {
            font-size: 32px;
            font-weight: 700;
            margin-bottom: 4px;
          }
          .metric-subtitle {
            font-size: 13px;
            opacity: 0.8;
          }
          .section {
            margin-bottom: 40px;
          }
          .section-title {
            font-size: 18px;
            font-weight: 700;
            color: #1f2937;
            margin-bottom: 20px;
            padding-bottom: 8px;
            border-bottom: 2px solid #e5e7eb;
          }
          table {
            width: 100%;
            border-collapse: collapse;
            background: #fff;
            border: 1px solid #e5e7eb;
            border-radius: 8px;
            overflow: hidden;
          }
          thead {
            background: #f9fafb;
          }
          th {
            padding: 12px;
            text-align: left;
            font-size: 13px;
            font-weight: 600;
            color: #6b7280;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .footer {
            margin-top: 24px;
            padding: 20px 40px;
            border-top: 2px solid #e5e7eb;
            text-align: center;
            color: #9ca3af;
            font-size: 12px;
            background: #fff;
          }
          
          .content {
            margin-top: 20px;
          }
          
          .section {
            page-break-inside: avoid;
          }
          
          table {
            page-break-inside: auto;
          }
          
          tr {
            page-break-inside: avoid;
            page-break-after: auto;
          }
          
          thead {
            display: table-header-group;
          }
          
          tfoot {
            display: table-footer-group;
          }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="logo">${escapeHtml(storeName || 'Provador')}</div>
          <div class="report-title">Relatório de Vendas</div>
          <div class="period">${periodLabels[period]}</div>
          <div class="date">Gerado em ${currentDate}</div>
        </div>

        <div class="metrics">
          <div class="metric-card">
            <div class="metric-label">Receita</div>
            <div class="metric-value">${formatCurrency(report.total_revenue)}</div>
            <div class="metric-subtitle">${plural(report.total_sales, 'venda realizada', 'vendas realizadas')}</div>
          </div>
          <div class="metric-card secondary">
            <div class="metric-label">Lucro das vendas</div>
            <div class="metric-value">${formatCurrency(report.total_profit)}</div>
            <div class="metric-subtitle">De cada R$ 100 vendidos, R$ ${report.profit_margin.toFixed(0)} de lucro</div>
          </div>
          <div class="metric-card">
            <div class="metric-label">Ticket Médio</div>
            <div class="metric-value">${formatCurrency(report.average_ticket)}</div>
            <div class="metric-subtitle">Por venda</div>
          </div>
          <div class="metric-card secondary">
            <div class="metric-label">Custo das peças vendidas</div>
            <div class="metric-value">${formatCurrency(report.total_cost)}</div>
            <div class="metric-subtitle">Custo total</div>
          </div>
        </div>

        <div class="section">
          <div class="section-title">Formas de Pagamento</div>
          <table>
            <thead>
              <tr>
                <th>Forma</th>
                <th style="text-align: center;">Vendas</th>
                <th style="text-align: right;">Total</th>
                <th style="text-align: right;">%</th>
              </tr>
            </thead>
            <tbody>
              ${paymentRows}
            </tbody>
          </table>
          ${
            report.payment_breakdown.some((b) => !!b.fiado)
              ? `<div style="font-size: 11px; color: #6b7280; margin-top: 8px;">${FIADO_REPORT_NOTE}</div>`
              : ''
          }
        </div>

        <div class="section">
          <div class="section-title">Mais vendidos</div>
          <table>
            <thead>
              <tr>
                <th style="width: 40px; text-align: center;">#</th>
                <th>Produto</th>
                <th style="text-align: right;">Receita</th>
              </tr>
            </thead>
            <tbody>
              ${productRows}
            </tbody>
          </table>
        </div>

        <div class="footer">
          <div>Gerado pelo Provador</div>
          <div style="margin-top: 4px;">© 2026 Todos os direitos reservados</div>
        </div>
      </body>
      </html>
    `;
  };

  /**
   * Converte o period selecionado em um range de datas (YYYY-MM-DD)
   */
  const getDateRangeForPeriod = (p: PeriodFilterType): { start_date: string; end_date: string } => {
    const toISODate = dateToIso;
    const today = new Date();
    const end_date = toISODate(today);
    const start = new Date(today);

    switch (p) {
      case 'custom':
        if (customRange) return { start_date: customRange.start, end_date: customRange.end };
        break;
      case 'today':
        break;
      case 'yesterday':
        start.setDate(start.getDate() - 1);
        return { start_date: toISODate(start), end_date: toISODate(start) };
      case 'last_7_days':
        start.setDate(start.getDate() - 6);
        break;
      case 'last_15_days':
        start.setDate(start.getDate() - 14);
        break;
      case 'this_month':
        start.setDate(1);
        break;
      case 'last_30_days':
        start.setDate(start.getDate() - 30);
        break;
      case 'last_2_months':
        start.setMonth(start.getMonth() - 2);
        break;
      case 'last_3_months':
        start.setMonth(start.getMonth() - 3);
        break;
      case 'last_6_months':
        start.setMonth(start.getMonth() - 6);
        break;
      case 'this_year':
        start.setMonth(0, 1);
        break;
    }

    return { start_date: toISODate(start), end_date };
  };

  /**
   * Escapa um campo para CSV (delimitador ";" — padrão do Excel PT-BR)
   */
  const csvField = (value: string | number): string => {
    const str = String(value);
    return /[;"\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };

  /**
   * Exportar relatório em CSV (lista detalhada de vendas do período)
   */
  const handleExportCSV = async () => {
    if (!report) {
      setErrorMessage('Nenhum relatório disponível para exportar');
      setShowErrorDialog(true);
      return;
    }

    try {
      setIsExporting(true);

      const { start_date, end_date } = getDateRangeForPeriod(period);
      const sales = await getSales({ start_date, end_date, limit: 1000 });

      const header = ['Data', 'Nº Venda', 'Cliente', 'Vendedor', 'Forma de Pagamento', 'Subtotal', 'Desconto', 'Total', 'Status']
        .map(csvField)
        .join(';');

      const rows = sales.map((sale) => {
        const date = parseApiDate(sale.created_at).toLocaleString('pt-BR');
        return [
          date,
          sale.sale_number,
          sale.customer_name || 'Consumidor final',
          sale.seller_name || '',
          paymentLabels[sale.payment_method] || sale.payment_method,
          sale.subtotal.toFixed(2).replace('.', ','),
          sale.discount_amount.toFixed(2).replace('.', ','),
          sale.total_amount.toFixed(2).replace('.', ','),
          sale.status,
        ].map(csvField).join(';');
      });

      const summary = [
        '',
        `Período: ${periodLabels[period]} (${start_date} a ${end_date})`,
        `Total de vendas: ${report.total_sales}`,
        `Receita total: ${report.total_revenue.toFixed(2).replace('.', ',')}`,
        `Lucro total: ${report.total_profit.toFixed(2).replace('.', ',')}`,
        `Ticket médio: ${report.average_ticket.toFixed(2).replace('.', ',')}`,
      ].join('\n');

      const csvContent = '﻿' + [header, ...rows].join('\n') + '\n' + summary;

      const fileName = `relatorio-vendas-${period}-${Date.now()}.csv`;
      if (Platform.OS === 'web') {
        // No navegador/PWA não há sistema de arquivos do app: baixa o CSV direto
        const url = URL.createObjectURL(new Blob([csvContent], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setShowSuccessDialog(true);
        return;
      }
      const filePath = `${FileSystem.documentDirectory}${fileName}`;

      await FileSystem.writeAsStringAsync(filePath, csvContent, {
        encoding: 'utf8',
      });

      await shareAsync(filePath, {
        mimeType: 'text/csv',
        dialogTitle: 'Exportar Relatório de Vendas (CSV)',
        UTI: 'public.comma-separated-values-text',
      });

      setShowSuccessDialog(true);
    } catch (error) {
      console.error('Erro ao exportar CSV:', error);
      setErrorMessage('Não foi possível exportar o relatório');
      setShowErrorDialog(true);
    } finally {
      setIsExporting(false);
    }
  };

  /**
   * Exportar relatório em PDF
   */
  const handleExportPDF = async () => {
    if (!report) {
      setErrorMessage('Nenhum relatório disponível para exportar');
      setShowErrorDialog(true);
      return;
    }

    try {
      setIsExporting(true);

      // Gerar HTML
      const html = generateHTMLContent();

      // No navegador/PWA o PDF vem do servidor; no celular gera o arquivo e compartilha
      if (Platform.OS === 'web') {
        await openSalesReportPdfWeb(period, activeRange);
        setShowSuccessDialog(true);
        return;
      }

      // Gerar PDF
      const { uri } = await Print.printToFileAsync({
        html,
        base64: false,
      });

      // Salvar em diretório de documentos
      const fileName = `relatorio-vendas-${period}-${Date.now()}.pdf`;
      const pdfPath = `${FileSystem.documentDirectory}${fileName}`;
      
      await FileSystem.moveAsync({
        from: uri,
        to: pdfPath,
      });

      // Compartilhar PDF
      await shareAsync(pdfPath, {
        mimeType: 'application/pdf',
        dialogTitle: 'Exportar Relatório de Vendas',
        UTI: 'com.adobe.pdf',
      });

      setShowSuccessDialog(true);
    } catch (error) {
      console.error('Erro ao exportar PDF:', error);
      setErrorMessage('Não foi possível exportar o relatório');
      setShowErrorDialog(true);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <View style={styles.container}>
      <Animated.View style={headerAnimStyle}>
        <PageHeader
          title="Relatório de Vendas"
          subtitle={report ? `${periodLabels[period]} • ${plural(report.total_sales, 'venda', 'vendas')}` : periodLabels[period]}
          showBackButton
          onBack={goBack}
          rightActions={[
            {
              icon: isExporting ? 'hourglass-outline' : 'download-outline',
              onPress: handleExportPDF,
            },
          ]}
        />
      </Animated.View>

      <Animated.View style={[styles.contentAnimation, contentAnimStyle]}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[styles.scrollContent, desktopContent]}
          refreshControl={
            <RefreshControl
              refreshing={isLoading}
              onRefresh={refetch}
              colors={[brandingColors.primary]}
              tintColor={brandingColors.primary}
            />
          }
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.periodContainer}>
            <PeriodFilter
              value={period as PeriodFilterValue}
              options={SALES_REPORT_PERIOD_OPTIONS}
              onChange={(value) => setPeriod(value as PeriodFilterType)}
            />
          </View>

          {period === 'custom' && (
            <DateRangeFields start={customRange?.start} end={customRange?.end} applyLabel="Ver relatório"
              onApply={(start, end) => setCustomRange({ start, end })} />
          )}

          {period === 'custom' && !customRange && (
            <Text style={styles.emptyStateDescription}>Escolha a data inicial e a final e toque em “Ver relatório”.</Text>
          )}

          {isLoading && !(period === 'custom' && !customRange) && (
            <ScreenLoader message="Carregando relatório..." />
          )}

          {!isLoading && !report && !(period === 'custom' && !customRange) && (
            <View style={styles.emptyStateCard}>
              <View style={[styles.emptyStateIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                <Ionicons name="bar-chart-outline" size={28} color={brandingColors.primary} />
              </View>
              <Text style={styles.emptyStateTitle}>Sem dados para este período</Text>
              <Text style={styles.emptyStateDescription}>
                Ajuste o filtro para visualizar vendas, lucro e ticket médio.
              </Text>
            </View>
          )}

          {!isLoading && report && (
            <>
              <View style={styles.metricsGrid}>
                <View style={styles.metricCardWide}>
                  <View style={styles.metricHeader}>
                    <View style={[styles.metricIconWrap, { backgroundColor: VALUE_COLORS.positive + '18' }]}>
                      <Ionicons name="cash-outline" size={18} color={VALUE_COLORS.positive} />
                    </View>
                    <Text style={styles.metricLabel}>Receita</Text>
                  </View>
                  <Money style={[styles.metricValue, { color: VALUE_COLORS.positive }]} value={Number(report.total_revenue)} />
                  <Text style={styles.metricCount}>{plural(report.total_sales, 'venda', 'vendas')}</Text>
                </View>

                <View style={styles.metricCardWide}>
                  <View style={styles.metricHeader}>
                    <View style={[styles.metricIconWrap, { backgroundColor: VALUE_COLORS.positive + '18' }]}>
                      <Ionicons name="trending-up" size={18} color={VALUE_COLORS.positive} />
                    </View>
                    <Text style={styles.metricLabel}>Lucro</Text>
                  </View>
                  <Money style={[styles.metricValue, { color: VALUE_COLORS.positive }]} value={Number(report.total_profit)} />
                  <Text style={styles.metricCount}>Margem de lucro: {formatPercent(report.profit_margin, 1)}</Text>
                </View>

                <View style={styles.metricCard}>
                  <View style={styles.metricHeader}>
                    <View style={[styles.metricIconWrap, { backgroundColor: Colors.light.info + '18' }]}>
                      <Ionicons name="receipt-outline" size={18} color={Colors.light.info} />
                    </View>
                    <Text style={styles.metricLabel}>Ticket Médio</Text>
                  </View>
                  <Money style={[styles.metricValue, { color: VALUE_COLORS.neutral }]} value={Number(report.average_ticket)} />
                  <Text style={styles.metricCount}>por venda</Text>
                </View>

                <View style={styles.metricCard}>
                  <View style={styles.metricHeader}>
                    <View style={[styles.metricIconWrap, { backgroundColor: VALUE_COLORS.warning + '18' }]}>
                      <Ionicons name="pricetag-outline" size={18} color={VALUE_COLORS.warning} />
                    </View>
                    <Text style={styles.metricLabel}>Custo das peças</Text>
                  </View>
                  <Money style={[styles.metricValue, { color: VALUE_COLORS.negative }]} value={Number(report.total_cost)} />
                  <Text style={styles.metricCount}>custo total</Text>
                </View>
              </View>

              {report.comparison && report.comparison.previous_total > 0 && (
                <View style={styles.compareRow}>
                  <Ionicons
                    name={report.comparison.is_growth ? 'trending-up' : 'trending-down'}
                    size={16}
                    color={report.comparison.is_growth ? VALUE_COLORS.positive : VALUE_COLORS.negative}
                  />
                  <Text style={styles.compareText}>
                    {report.comparison.is_growth ? 'Vendeu ' : 'Vendeu '}
                    <Text style={{ fontWeight: '800', color: report.comparison.is_growth ? VALUE_COLORS.positive : VALUE_COLORS.negative }}>
                      {formatPercent(Math.abs(report.comparison.percentage_change), 0)} {report.comparison.is_growth ? 'a mais' : 'a menos'}
                    </Text>
                    {' '}que nos {daysLabel} anteriores ({formatCurrency(report.comparison.previous_total)}, {plural(report.comparison.previous_sales, 'venda', 'vendas')})
                  </Text>
                </View>
              )}

              <View style={styles.sectionCard}>
                <View style={styles.cardHeader}>
                  <View style={[styles.sectionIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                    <Ionicons name="stats-chart-outline" size={16} color={brandingColors.primary} />
                  </View>
                  <Text style={styles.cardTitle}>Resumo do período</Text>
                </View>
                {[
                  ['Peças vendidas', `${report.pieces_sold ?? 0} un`],
                  ['Peças por venda', report.total_sales > 0 ? ((report.pieces_sold ?? 0) / report.total_sales).toFixed(1).replace('.', ',') : '0'],
                  ['Descontos dados', formatCurrency(report.discount_total ?? 0)],
                  ['Vendas com cliente cadastrado', `${report.sales_with_customer ?? 0} de ${report.total_sales}`],
                  ['Devoluções e trocas (já descontadas da receita)', `${report.returns_count ?? 0} (${formatCurrency(report.returns_total ?? 0)})`],
                  ['Vendas canceladas (não contam acima)', `${report.cancelled_count ?? 0} (${formatCurrency(report.cancelled_total ?? 0)})`],
                ].map(([label, value]) => (
                  <View key={label} style={styles.kvRow}>
                    <Text style={styles.kvLabel}>{label}</Text>
                    <Text style={styles.kvValue}>{value}</Text>
                  </View>
                ))}
              </View>

              {dayBars.length > 1 && (
                <View style={styles.sectionCard}>
                  <View style={styles.cardHeader}>
                    <View style={[styles.sectionIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                      <Ionicons name="calendar-outline" size={16} color={brandingColors.primary} />
                    </View>
                    <Text style={styles.cardTitle}>{dayBarsByMonth ? 'Mês a mês' : 'Dia a dia'}</Text>
                  </View>
                  <View style={styles.barsArea}>
                    {dayBars.map((d) => (
                      <View key={d.key} style={styles.barCol}>
                        <View style={[styles.bar, { height: Math.max(3, (d.revenue / dayBarsMax) * 90), backgroundColor: d.key === bestDayKey ? VALUE_COLORS.positive : brandingColors.primary }]} />
                      </View>
                    ))}
                  </View>
                  <View style={styles.barsLegend}>
                    <Text style={styles.kvLabel}>{dayBars[0].label}</Text>
                    <Text style={styles.kvLabel}>{dayBars[dayBars.length - 1].label}</Text>
                  </View>
                  {bestDay && (
                    <Text style={styles.sectionNote}>
                      Melhor {dayBarsByMonth ? 'mês' : 'dia'} (barra verde): {bestDay.label}, {formatCurrency(bestDay.revenue)} em {plural(bestDay.sales, 'venda', 'vendas')}.
                    </Text>
                  )}
                </View>
              )}

              {weekdayRows.some((w) => w.revenue > 0) && (
                <View style={styles.sectionCard}>
                  <View style={styles.cardHeader}>
                    <View style={[styles.sectionIconWrap, { backgroundColor: VALUE_COLORS.warning + '18' }]}>
                      <Ionicons name="today-outline" size={16} color={VALUE_COLORS.warning} />
                    </View>
                    <Text style={styles.cardTitle}>Vendas por dia da semana</Text>
                  </View>
                  {weekdayRows.map((w) => (
                    <View key={w.weekday} style={styles.hbarRow}>
                      <Text style={styles.hbarLabel}>{WEEKDAYS[w.weekday]}</Text>
                      <View style={styles.hbarTrack}>
                        <View style={[styles.hbarFill, { width: `${Math.max(2, (w.revenue / weekdayMax) * 100)}%`, backgroundColor: w.weekday === bestWeekday ? VALUE_COLORS.positive : brandingColors.primary }]} />
                      </View>
                      <Text style={styles.hbarValue}>{formatCurrency(w.revenue)}</Text>
                    </View>
                  ))}
                  <Text style={styles.sectionNote}>Soma de todas as semanas do período. Verde é o dia que mais vendeu.</Text>
                </View>
              )}

              <View style={styles.sectionCard}>
                <View style={styles.cardHeader}>
                  <View style={[styles.sectionIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                    <Ionicons name="card-outline" size={16} color={brandingColors.primary} />
                  </View>
                  <Text style={styles.cardTitle}>Formas de Pagamento</Text>
                </View>

                {report.payment_breakdown.length === 0 ? (
                  <Text style={styles.sectionEmptyText}>Nenhum pagamento registrado no período.</Text>
                ) : (
                  report.payment_breakdown.map((item, index) => (
                    <View key={`${item.method}-${index}`} style={styles.paymentRow}>
                      <View style={styles.paymentInfo}>
                        <Text style={styles.paymentMethod} numberOfLines={1}>
                          {paymentLabels[item.method] || item.method}
                        </Text>
                        <Text style={styles.paymentCount}>{item.method === 'exchange_credit' ? 'não entrou dinheiro: a peça que voltou pagou a nova' : plural(item.count, 'venda', 'vendas')}</Text>
                        {!!fiadoSituationText(item.fiado, formatCurrency) && (
                          <Text style={styles.paymentFiado} testID="relatorio-fiado-situacao">{fiadoSituationText(item.fiado, formatCurrency)}</Text>
                        )}
                      </View>
                      <View style={styles.paymentValues}>
                        <Text style={styles.paymentTotal}>{formatCurrency(item.total)}</Text>
                        <Text style={styles.paymentPercent}>{formatPercent(item.percentage, 1)} das vendas</Text>
                      </View>
                    </View>
                  ))
                )}
                {report.payment_breakdown.some((b) => !!b.fiado) && (
                  <View style={styles.fiadoNote} testID="relatorio-fiado-nota">
                    <Text style={styles.paymentCount}>{FIADO_REPORT_NOTE}</Text>
                    <TouchableOpacity onPress={() => router.push('/finance/receivables' as any)} accessibilityRole="button" accessibilityLabel="Ver o crediário" hitSlop={8}>
                      <Text style={[styles.fiadoLink, { color: brandingColors.primary }]}>Ver o crediário</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>

              <View style={styles.sectionCard}>
                <View style={styles.cardHeader}>
                  <View style={[styles.sectionIconWrap, { backgroundColor: VALUE_COLORS.warning + '18' }]}>
                    <Ionicons name="trophy-outline" size={16} color={VALUE_COLORS.warning} />
                  </View>
                  <Text style={styles.cardTitle}>Mais vendidos</Text>
                </View>

                {report.top_products.length === 0 ? (
                  <Text style={styles.sectionEmptyText}>Nenhum produto vendido no período.</Text>
                ) : (
                  report.top_products.map((product, index) => (
                    <View
                      key={`${product.product_id}-${product.variant_id ?? 'base'}-${index}`}
                      style={styles.productRow}
                    >
                      <View style={styles.productRank}>
                        <Text style={styles.rankNumber}>#{index + 1}</Text>
                      </View>
                      <View style={styles.productInfo}>
                        <Text style={styles.productName} numberOfLines={1}>{product.product_name}</Text>
                        {(getVariantLabel(product) || product.variant_sku) && (
                          <View style={styles.productVariantRow}>
                            {getVariantLabel(product) && (
                              <View style={styles.variantBadge}>
                                <Ionicons name="color-filter-outline" size={11} color={Colors.light.info} />
                                <Text style={styles.variantBadgeText} numberOfLines={1}>
                                  {getVariantLabel(product)}
                                </Text>
                              </View>
                            )}
                            {product.variant_display_code || product.variant_short_code ? (
                              <View style={styles.codeBadge}>
                                <Text style={styles.codeBadgeText}>{product.variant_display_code ?? `#${String(product.variant_short_code).padStart(4, '0')}`}</Text>
                              </View>
                            ) : null}
                            {product.variant_sku && (
                              <View style={styles.skuBadge}>
                                <Text style={styles.skuBadgeText} numberOfLines={1}>Cód. {product.variant_sku}</Text>
                              </View>
                            )}
                          </View>
                        )}
                        <Text style={styles.productStats} numberOfLines={1}>
                          {product.quantity_sold} un • Margem de lucro: {formatPercent(product.margin, 1)}
                        </Text>
                      </View>
                      <View style={styles.productValues}>
                        <Text style={styles.productRevenue}>{formatCurrency(product.revenue)}</Text>
                        <Text style={styles.productProfit}>+{formatCurrency(product.profit)}</Text>
                      </View>
                    </View>
                  ))
                )}
              </View>

              {(report.by_category?.length ?? 0) > 0 && (
                <View style={styles.sectionCard}>
                  <View style={styles.cardHeader}>
                    <View style={[styles.sectionIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                      <Ionicons name="pricetags-outline" size={16} color={brandingColors.primary} />
                    </View>
                    <Text style={styles.cardTitle}>Vendas por categoria</Text>
                  </View>
                  {report.by_category!.map((c) => (
                    <CategoryRow key={c.category} c={c} period={period} range={activeRange} color={brandingColors.primary} />
                  ))}
                </View>
              )}

              {(report.by_seller?.length ?? 0) > 0 && (
                <View style={styles.sectionCard}>
                  <View style={styles.cardHeader}>
                    <View style={[styles.sectionIconWrap, { backgroundColor: Colors.light.info + '18' }]}>
                      <Ionicons name="people-outline" size={16} color={Colors.light.info} />
                    </View>
                    <Text style={styles.cardTitle}>Vendas por vendedor</Text>
                  </View>
                  {report.by_seller!.map((v) => (
                    <View key={v.seller_id} style={styles.catRow}>
                      <View style={styles.catTop}>
                        <Text style={styles.catName} numberOfLines={1}>{v.seller_name}</Text>
                        <Text style={styles.catValue}>{formatCurrency(v.revenue)}</Text>
                      </View>
                      <Text style={styles.catMeta}>{sellerLine(v, formatCurrency)} · {formatPercent(v.percentage, 0)} do total</Text>
                    </View>
                  ))}
                </View>
              )}
            </>
          )}
        </ScrollView>
      </Animated.View>

      {/* Diálogos */}
      <ConfirmDialog
        visible={showSuccessDialog}
        title="Sucesso!"
        message="Relatório exportado com sucesso"
        confirmText="OK"
        cancelText=""
        onConfirm={() => setShowSuccessDialog(false)}
        onCancel={() => setShowSuccessDialog(false)}
        type="success"
        icon="checkmark-circle"
      />

      <ConfirmDialog
        visible={showErrorDialog}
        title="Erro"
        message={errorMessage}
        confirmText="OK"
        cancelText=""
        onConfirm={() => setShowErrorDialog(false)}
        onCancel={() => setShowErrorDialog(false)}
        type="danger"
        icon="alert-circle"
      />
    </View>
  );
}

/** Linha de "Vendas por categoria": toque abre os modelos vendidos (modelo, cor e tamanho, em peças e já sem o que voltou). */
function CategoryRow({ c, period, range, color }: {
  c: { category: string; pieces: number; revenue: number; profit: number; percentage: number };
  period: string; range: { start: string; end: string } | null; color: string;
}) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: ['sales-category-items', c.category, period, range?.start, range?.end],
    queryFn: () => getSalesCategoryItems(c.category, period as any, range),
    enabled: open,
  });
  const models = new Map<number, { name: string; pieces: number; revenue: number; vars: CategoryItemSales[] }>();
  for (const it of data?.items ?? []) {
    const m = models.get(it.product_id) ?? { name: it.product_name, pieces: 0, revenue: 0, vars: [] };
    m.pieces += it.pieces;
    m.revenue += it.revenue;
    m.vars.push(it);
    models.set(it.product_id, m);
  }
  return (
    <View style={styles.catRow}>
      <TouchableOpacity onPress={() => setOpen((v) => !v)} activeOpacity={0.7} accessibilityRole="button"
        accessibilityState={{ expanded: open }} accessibilityLabel={`${c.category}, ${open ? 'ocultar' : 'ver'} os modelos vendidos`} testID={`cat-${c.category}`}>
        <View style={styles.catTop}>
          <Text style={styles.catName} numberOfLines={1}>{c.category}</Text>
          <Text style={styles.catValue}>{formatCurrency(c.revenue)}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.light.textSecondary} />
        </View>
        <View style={styles.hbarTrack}>
          <View style={[styles.hbarFill, { width: `${Math.max(2, c.percentage)}%`, backgroundColor: color }]} />
        </View>
        <Text style={styles.catMeta}>{plural(c.pieces, 'peça', 'peças')} · {formatPercent(c.percentage, 0)} da receita · lucro {formatCurrency(c.profit)}</Text>
      </TouchableOpacity>
      {open && (
        <View style={styles.catModels}>
          {isLoading && <Text style={styles.catMeta}>Carregando os modelos...</Text>}
          {isError && <Text style={styles.catMeta}>Não consegui abrir os modelos. Tente de novo.</Text>}
          {!isLoading && !isError && models.size === 0 && <Text style={styles.catMeta}>Nenhuma peça vendida neste período.</Text>}
          {Array.from(models.entries()).map(([pid, m]) => (
            <View key={pid} style={styles.catModel} testID={`cat-model-${pid}`}>
              <View style={styles.catTop}>
                <Text style={styles.catModelName} numberOfLines={2}>{m.name}</Text>
                <Text style={styles.catModelQty}>{m.pieces} {m.pieces === 1 ? 'peça' : 'peças'}</Text>
              </View>
              {m.vars.map((v) => (
                <View key={`${pid}-${v.variant_id ?? 'x'}`} style={styles.catTop}>
                  <Text style={[styles.catMeta, { flex: 1, minWidth: 0 }]} numberOfLines={1}>{v.variant || 'Sem cor ou tamanho'}</Text>
                  <Text style={[styles.catMeta, { flexShrink: 0 }]}>{v.pieces} {v.pieces === 1 ? 'peça' : 'peças'} · {formatCurrency(v.revenue)}</Text>
                </View>
              ))}
            </View>
          ))}
          {!!data && models.size > 0 && (
            <Text style={styles.catMeta}>{data.pieces} {data.pieces === 1 ? 'peça' : 'peças'} em {data.models} {data.models === 1 ? 'modelo' : 'modelos'}, sem o que voltou.</Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  headerAnimation: {
    zIndex: 2,
  },
  contentAnimation: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    paddingBottom: theme.spacing.xxl,
    gap: theme.spacing.sm,
  },
  compareRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
    paddingHorizontal: theme.spacing.xs,
  },
  compareText: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, lineHeight: 19 },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, gap: 12 },
  kvLabel: { flexShrink: 1, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  kvValue: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  barsArea: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 96, marginTop: 4 },
  barCol: { flex: 1, justifyContent: 'flex-end' },
  bar: { width: '100%', borderRadius: 2 },
  barsLegend: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  sectionNote: { marginTop: 8, fontSize: 12, color: Colors.light.textSecondary, lineHeight: 17 },
  hbarRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  hbarLabel: { width: 62, fontSize: 12, color: Colors.light.textSecondary },
  hbarTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: Colors.light.backgroundSecondary, overflow: 'hidden' },
  hbarFill: { height: 8, borderRadius: 4 },
  hbarValue: { width: 84, textAlign: 'right', fontSize: 12, fontWeight: '700', color: Colors.light.text },
  catRow: { paddingVertical: 7, gap: 4 },
  catModels: { marginTop: 6, paddingLeft: 10, gap: 10, alignSelf: 'stretch', minWidth: 0, borderLeftWidth: 2, borderLeftColor: Colors.light.border },
  catModel: { gap: 2 },
  catModelName: { flex: 1, fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.text },
  catModelQty: { flexShrink: 0, fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  catTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  catName: { flex: 1, fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  catValue: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  catMeta: { fontSize: 12, color: Colors.light.textSecondary },
  codeBadge: { backgroundColor: Colors.light.backgroundSecondary, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  codeBadgeText: { fontSize: 12, fontWeight: '700', color: Colors.light.text },
  periodContainer: {
    alignItems: 'flex-start',
  },
  loadingStateCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingVertical: theme.spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
    ...theme.shadows.sm,
  },
  loadingText: {
    marginTop: theme.spacing.sm,
    color: Colors.light.textSecondary,
    fontSize: theme.fontSize.sm,
  },
  emptyStateCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xxl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.xl,
    alignItems: 'center',
    ...theme.shadows.sm,
  },
  emptyStateIconWrap: {
    width: 64,
    height: 64,
    borderRadius: theme.borderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.spacing.md,
  },
  emptyStateTitle: {
    fontSize: theme.fontSize.lg,
    fontWeight: '800',
    color: Colors.light.text,
    textAlign: 'center',
    marginBottom: theme.spacing.xs,
  },
  emptyStateDescription: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.xs + 2,
  },
  metricCardWide: {
    width: '100%',
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
    padding: theme.spacing.sm + 2,
    ...theme.shadows.sm,
  },
  metricCard: {
    width: '48%',
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
    padding: theme.spacing.sm + 2,
    ...theme.shadows.sm,
  },
  metricHeader: {
    marginBottom: theme.spacing.xs,
    gap: theme.spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
  },
  metricIconWrap: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metricLabel: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  metricValue: {
    fontSize: theme.fontSize.xl,
    fontWeight: '800',
    color: Colors.light.text,
    letterSpacing: -0.5,
  },
  metricCount: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: theme.spacing.xxs,
  },
  sectionCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: theme.spacing.sm + 2,
    ...theme.shadows.sm,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
    marginBottom: theme.spacing.sm,
  },
  sectionIconWrap: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: theme.fontSize.base,
    fontWeight: '700',
    color: Colors.light.text,
  },
  sectionEmptyText: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    paddingVertical: theme.spacing.xs,
  },
  paymentRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: theme.spacing.xs + 3,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
  },
  paymentInfo: {
    flex: 1,
    minWidth: 0,
  },
  paymentMethod: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.text,
  },
  paymentCount: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: theme.spacing.xxs,
  },
  paymentFiado: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.text,
    fontWeight: '600',
    marginTop: theme.spacing.xxs,
  },
  fiadoNote: {
    gap: theme.spacing.xs,
    paddingTop: theme.spacing.sm,
  },
  fiadoLink: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
  },
  paymentValues: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  paymentTotal: {
    fontSize: theme.fontSize.base,
    fontWeight: '800',
    color: VALUE_COLORS.neutral,
  },
  paymentPercent: {
    fontSize: theme.fontSize.xs,
    color: VALUE_COLORS.positive,
    fontWeight: '700',
    marginTop: theme.spacing.xxs,
  },
  productRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.sm,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: Colors.light.backgroundSecondary,
    gap: theme.spacing.xs + 2,
    marginBottom: theme.spacing.xs,
  },
  productRank: {
    width: 36,
    height: 36, // altura-fixa-ok: medalha circular do ranking
    borderRadius: theme.borderRadius.full,
    backgroundColor: Colors.light.info + '14',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rankNumber: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.info,
  },
  productInfo: {
    flex: 1,
    minWidth: 0,
  },
  productVariantRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.xxs + 2,
    marginTop: theme.spacing.xxs + 1,
  },
  variantBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: theme.spacing.xs,
    paddingVertical: 3,
    borderRadius: theme.borderRadius.full,
    backgroundColor: Colors.light.info + '14',
  },
  variantBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.info,
    maxWidth: 140,
  },
  skuBadge: {
    paddingHorizontal: theme.spacing.xs,
    paddingVertical: 3,
    borderRadius: theme.borderRadius.full,
    backgroundColor: VALUE_COLORS.warning + '1f',
  },
  skuBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: VALUE_COLORS.warning,
    maxWidth: 120,
  },
  productName: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.text,
  },
  productStats: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: theme.spacing.xxs + 1,
  },
  productValues: {
    alignItems: 'flex-end',
    flexShrink: 0,
    marginTop: 2,
  },
  productRevenue: {
    fontSize: theme.fontSize.base,
    fontWeight: '800',
    color: VALUE_COLORS.neutral,
  },
  productProfit: {
    fontSize: theme.fontSize.xs,
    fontWeight: '700',
    color: VALUE_COLORS.positive,
    marginTop: theme.spacing.xxs,
  },
});
