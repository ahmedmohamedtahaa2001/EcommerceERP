import { useState, useCallback } from 'react';

export interface InventoryItem {
  id: string;
  name: string;
  sku: string;
  quantity: number;
  price: number;
}

export function useInventory() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchInventory = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      // TODO: Implement inventory API call
      setItems([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch inventory');
    } finally {
      setLoading(false);
    }
  }, []);

  const addItem = useCallback(async (item: Omit<InventoryItem, 'id'>) => {
    try {
      // TODO: Implement add item API call
      const newItem = { ...item, id: Date.now().toString() };
      setItems([...items, newItem]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add item');
    }
  }, [items]);

  return {
    items,
    loading,
    error,
    fetchInventory,
    addItem,
  };
}
