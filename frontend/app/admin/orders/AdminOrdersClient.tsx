'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { adminFetcher } from '@/lib/swr';
import { Button, Card, CardContent, Input } from '@/components/ui';
import { Search, Eye, ShoppingCart, Download } from 'lucide-react';
import type { Order, PaginatedResponse } from '@/types';
import { orderStatusClass } from '@/lib/orderStatus';
import adminApi from '@/lib/adminApi';
import { useHasCap } from '@/lib/backstageCaps';

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}
function firstOfMonthStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

export function AdminOrdersClient() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [exportFrom, setExportFrom] = useState(firstOfMonthStr());
  const [exportTo, setExportTo] = useState(todayStr());
  const [exporting, setExporting] = useState(false);
  const canExport = useHasCap()('system.export_data');

  const { data, isLoading } = useSWR<PaginatedResponse<Order>>(
    `/orders?page=${page}&limit=10${search ? `&search=${search}` : ''}`,
    adminFetcher
  );

  const orders = data?.data || [];
  const totalPages = data?.total_pages || 1;

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const formatPrice = (price: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
    }).format(price);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const res = await adminApi.get('/orders/export', {
        params: { from: exportFrom, to: exportTo },
        responseType: 'text',
      });
      const blob = new Blob([res.data as string], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `transactions-${exportFrom}-${exportTo}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-8">
        <h1 className="text-3xl font-bold">Orders</h1>
        {/* CSV export */}
        {canExport && <div className="flex items-center gap-2">
          <input
            type="date"
            value={exportFrom}
            onChange={(e) => setExportFrom(e.target.value)}
            className="px-2 py-1.5 text-sm border border-foreground/20 rounded bg-background"
            title="Export from"
          />
          <span className="text-sm text-foreground/50">to</span>
          <input
            type="date"
            value={exportTo}
            onChange={(e) => setExportTo(e.target.value)}
            className="px-2 py-1.5 text-sm border border-foreground/20 rounded bg-background"
            title="Export to"
          />
          <Button
            size="sm"
            variant="outline"
            onClick={handleExport}
            isLoading={exporting}
            className="flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </Button>
        </div>}
      </div>

      {/* Search */}
      <div className="mb-6">
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-foreground/50" />
          <Input
            type="text"
            placeholder="Search by order number..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10"
          />
        </div>
      </div>

      {/* Orders Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center">Loading...</div>
          ) : orders.length === 0 ? (
            <div className="p-8 text-center">
              <ShoppingCart className="w-12 h-12 mx-auto text-foreground/30 mb-4" />
              <p className="text-foreground/60">No orders found</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-foreground/5 border-b border-foreground/10">
                  <tr>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Order</th>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Customer</th>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Date</th>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Status</th>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Payment</th>
                    <th className="px-6 py-3 text-left text-sm font-medium text-foreground/70">Total</th>
                    <th className="px-6 py-3 text-right text-sm font-medium text-foreground/70">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-foreground/10">
                  {orders.map((order) => (
                    <tr key={order.id} className="hover:bg-foreground/5">
                      <td className="px-6 py-4">
                        <span className="font-medium">#{order.order_number}</span>
                      </td>
                      <td className="px-6 py-4 text-foreground/70">
                        {order.email || 'Registered User'}
                      </td>
                      <td className="px-6 py-4 text-foreground/70">
                        {formatDate(order.created_at)}
                      </td>
                      <td className="px-6 py-4">
                        <span className={`text-xs px-2 py-1 rounded-full ${orderStatusClass(order.status)}`}>
                          {order.status}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span className={`text-xs px-2 py-1 rounded-full ${
                          order.paid_at ? 'bg-green-500/10 text-green-500' :
                          order.status === 'pending' ? 'bg-yellow-500/10 text-yellow-500' :
                          'bg-red-500/10 text-red-500'
                        }`}>
                          {order.paid_at ? 'paid' : order.status === 'pending' ? 'pending' : 'unpaid'}
                        </span>
                      </td>
                      <td className="px-6 py-4 font-medium">
                        {formatPrice(order.total)}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <Link href={`/admin/orders/${order.id}`}>
                          <Button variant="ghost" size="sm">
                            <Eye className="w-4 h-4" />
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex justify-center gap-2 mt-6">
          <Button
            variant="outline"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page === 1}
          >
            Previous
          </Button>
          <span className="flex items-center px-4 text-sm text-foreground/60">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page === totalPages}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
