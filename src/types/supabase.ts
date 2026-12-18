export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      bottles: {
        Row: {
          bottleSize: number | null
          createdAt: string | null
          id: string
          openedDate: string | null
          productId: string
          remainingMl: number | null
          shopId: string
          status: string | null
          updatedAt: string | null
        }
        Insert: {
          bottleSize?: number | null
          createdAt?: string | null
          id: string
          openedDate?: string | null
          productId: string
          remainingMl?: number | null
          shopId: string
          status?: string | null
          updatedAt?: string | null
        }
        Update: {
          bottleSize?: number | null
          createdAt?: string | null
          id?: string
          openedDate?: string | null
          productId?: string
          remainingMl?: number | null
          shopId?: string
          status?: string | null
          updatedAt?: string | null
        }
        Relationships: []
      }
      credits: {
        Row: {
          actorName: string | null
          actorRole: string | null
          accountId: string | null
          amount: number
          createdAt: string | null
          createdAtClient: string | null
          createdBy: string | null
          creditType: string | null
          customerId: string | null
          description: string | null
          entityContact: string | null
          entityName: string | null
          id: string
          paymentMethod: string | null
          shopId: string
          supplierId: string | null
          transactionType: string | null
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          accountId?: string | null
          amount?: number
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          creditType?: string | null
          customerId?: string | null
          description?: string | null
          entityContact?: string | null
          entityName?: string | null
          id: string
          paymentMethod?: string | null
          shopId: string
          supplierId?: string | null
          transactionType?: string | null
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          accountId?: string | null
          amount?: number
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          creditType?: string | null
          customerId?: string | null
          description?: string | null
          entityContact?: string | null
          entityName?: string | null
          id?: string
          paymentMethod?: string | null
          shopId?: string
          supplierId?: string | null
          transactionType?: string | null
        }
        Relationships: []
      }
      customers: {
        Row: {
          createdAt: string | null
          createdAtClient: string | null
          creditBalance: number | null
          deletedAt: string | null
          deletedBy: string | null
          deleteReason: string | null
          email: string | null
          id: string
          name: string
          phone: string | null
          shopId: string
          updatedAt: string | null
        }
        Insert: {
          createdAt?: string | null
          createdAtClient?: string | null
          creditBalance?: number | null
          deletedAt?: string | null
          deletedBy?: string | null
          deleteReason?: string | null
          email?: string | null
          id: string
          name: string
          phone?: string | null
          shopId: string
          updatedAt?: string | null
        }
        Update: {
          createdAt?: string | null
          createdAtClient?: string | null
          creditBalance?: number | null
          deletedAt?: string | null
          deletedBy?: string | null
          deleteReason?: string | null
          email?: string | null
          id?: string
          name?: string
          phone?: string | null
          shopId?: string
          updatedAt?: string | null
        }
        Relationships: []
      }
      daily_summaries: {
        Row: {
          createdAt: string | null
          data: Json | null
          id: string
          shopId: string
          summaryDate: string | null
        }
        Insert: {
          createdAt?: string | null
          data?: Json | null
          id: string
          shopId: string
          summaryDate?: string | null
        }
        Update: {
          createdAt?: string | null
          data?: Json | null
          id?: string
          shopId?: string
          summaryDate?: string | null
        }
        Relationships: []
      }
      allowance_usage: {
        Row: {
          actorName: string | null
          actorRole: string | null
          allowanceId: string
          amountPayable: number
          withinQuantity: number | null
          overQuantity: number | null
          chargeRate: number | null
          benefitCharge: number | null
          overCharge: number | null
          allowanceExpenseAmount: number
          costMissing: boolean
          expenseId: string | null
          createdAt: string
          createdBy: string | null
          customerId: string
          id: string
          kind: string
          note: string | null
          productName: string | null
          quantity: number
          shopId: string
          updatedAt: string
          usageDate: string
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          allowanceId: string
          amountPayable?: number
          withinQuantity?: number | null
          overQuantity?: number | null
          chargeRate?: number | null
          benefitCharge?: number | null
          overCharge?: number | null
          allowanceExpenseAmount?: number
          costMissing?: boolean
          expenseId?: string | null
          createdAt?: string
          createdBy?: string | null
          customerId: string
          id: string
          kind: string
          note?: string | null
          productName?: string | null
          quantity: number
          shopId: string
          updatedAt?: string
          usageDate: string
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          allowanceId?: string
          amountPayable?: number
          withinQuantity?: number | null
          overQuantity?: number | null
          chargeRate?: number | null
          benefitCharge?: number | null
          overCharge?: number | null
          allowanceExpenseAmount?: number
          costMissing?: boolean
          expenseId?: string | null
          createdAt?: string
          createdBy?: string | null
          customerId?: string
          id?: string
          kind?: string
          note?: string | null
          productName?: string | null
          quantity?: number
          shopId?: string
          updatedAt?: string
          usageDate?: string
        }
        Relationships: []
      }
      employee_allowances: {
        Row: {
          actorName: string | null
          actorRole: string | null
          coilBenefitType: string
          coilMonthlyLimit: number
          coilPrice: number
          createdAt: string
          createdBy: string | null
          customerId: string
          codeSetAt: string | null
          employeeCodeHash: string | null
          employeeKey: string
          employeeName: string
          id: string
          isActive: boolean
          monthlyMlAllowance: number
          notes: string | null
          overuseChargeMode: string
          customOverMlRate: number | null
          customOverCoilAmount: number | null
          overuseMode: string
          shopId: string
          updatedAt: string
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          coilBenefitType?: string
          coilMonthlyLimit?: number
          coilPrice?: number
          createdAt?: string
          createdBy?: string | null
          codeSetAt?: string | null
          customerId: string
          employeeCodeHash?: string | null
          employeeKey?: string
          employeeName: string
          id: string
          isActive?: boolean
          monthlyMlAllowance?: number
          notes?: string | null
          overuseChargeMode?: string
          customOverMlRate?: number | null
          customOverCoilAmount?: number | null
          overuseMode?: string
          shopId: string
          updatedAt?: string
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          coilBenefitType?: string
          coilMonthlyLimit?: number
          coilPrice?: number
          createdAt?: string
          createdBy?: string | null
          codeSetAt?: string | null
          customerId?: string
          employeeCodeHash?: string | null
          employeeKey?: string
          employeeName?: string
          id?: string
          isActive?: boolean
          monthlyMlAllowance?: number
          notes?: string | null
          overuseChargeMode?: string
          customOverMlRate?: number | null
          customOverCoilAmount?: number | null
          overuseMode?: string
          shopId?: string
          updatedAt?: string
        }
        Relationships: []
      }
      expense_items: {
        Row: {
          createdAt: string
          expenseId: string
          id: string
          lineTotal: number
          productId: string
          productName: string
          shopId: string
          unitPrice: number
          units: number
        }
        Insert: {
          createdAt?: string
          expenseId: string
          id: string
          lineTotal: number
          productId: string
          productName?: string
          shopId: string
          unitPrice: number
          units: number
        }
        Update: {
          createdAt?: string
          expenseId?: string
          id?: string
          lineTotal?: number
          productId?: string
          productName?: string
          shopId?: string
          unitPrice?: number
          units?: number
        }
        Relationships: []
      }
      expenses: {
        Row: {
          actorName: string | null
          actorRole: string | null
          amount: number
          category: string | null
          createdAt: string | null
          createdAtClient: string | null
          createdBy: string | null
          description: string | null
          expenseDate: string | null
          paymentDate?: string | null
          servicePeriodStart?: string | null
          servicePeriodEnd?: string | null
          id: string
          paidFromAccountId: string | null
          vendorId: string | null
          allowanceUsageId?: string | null
          cashReconciliationId?: string | null
          creditWaiverId?: string | null
          customerCashExchangeId?: string | null
          shopId: string
          updatedAt: string | null
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          amount?: number
          category?: string | null
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          description?: string | null
          expenseDate?: string | null
          paymentDate?: string | null
          servicePeriodStart?: string | null
          servicePeriodEnd?: string | null
          id: string
          paidFromAccountId?: string | null
          vendorId?: string | null
          allowanceUsageId?: string | null
          cashReconciliationId?: string | null
          creditWaiverId?: string | null
          customerCashExchangeId?: string | null
          shopId: string
          updatedAt?: string | null
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          amount?: number
          category?: string | null
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          description?: string | null
          expenseDate?: string | null
          paymentDate?: string | null
          servicePeriodStart?: string | null
          servicePeriodEnd?: string | null
          id?: string
          paidFromAccountId?: string | null
          vendorId?: string | null
          allowanceUsageId?: string | null
          cashReconciliationId?: string | null
          creditWaiverId?: string | null
          customerCashExchangeId?: string | null
          shopId?: string
          updatedAt?: string | null
        }
        Relationships: []
      }
      finance_accounts: {
        Row: {
          accessScope?: string | null
          accountClass?: string | null
          accountNumber: string | null
          counterpartyShopId?: string | null
          bankGroupKey?: string | null
          bankGroupTotalShopId?: string | null
          archivedAt: string | null
          balance: number
          bankName: string | null
          createdAt: string
          id: string
          isArchived: boolean
          isOverdrawn: boolean
          name: string
          ownerShopId: string
          shareScope?: string | null
          shopId: string
          type: string
          updatedAt: string
        }
        Insert: {
          accessScope?: string | null
          accountClass?: string | null
          accountNumber?: string | null
          counterpartyShopId?: string | null
          bankGroupKey?: string | null
          bankGroupTotalShopId?: string | null
          archivedAt?: string | null
          balance?: number
          bankName?: string | null
          createdAt?: string
          id?: string
          isArchived?: boolean
          isOverdrawn?: boolean
          name: string
          ownerShopId: string
          shareScope?: string | null
          shopId: string
          type: string
          updatedAt?: string
        }
        Update: {
          accessScope?: string | null
          accountClass?: string | null
          accountNumber?: string | null
          counterpartyShopId?: string | null
          bankGroupKey?: string | null
          bankGroupTotalShopId?: string | null
          archivedAt?: string | null
          balance?: number
          bankName?: string | null
          createdAt?: string
          id?: string
          isArchived?: boolean
          isOverdrawn?: boolean
          name?: string
          ownerShopId?: string
          shareScope?: string | null
          shopId?: string
          type?: string
          updatedAt?: string
        }
        Relationships: []
      }
      finance_transactions: {
        Row: {
          accountId: string
          actorName: string | null
          actorRole: string | null
          amount: number
          category: string | null
          counterpartyAccountId: string | null
          createdAt: string
          createdBy: string | null
          description: string | null
          direction: string
          id: string
          notes: string | null
          occurredAt: string
          ownerShopId: string
          paidTo: string | null
          referenceId: string | null
          referenceType: string | null
          shopId: string
          transferId: string | null
          type: string
          updatedAt: string
        }
        Insert: {
          accountId: string
          actorName?: string | null
          actorRole?: string | null
          amount: number
          category?: string | null
          counterpartyAccountId?: string | null
          createdAt?: string
          createdBy?: string | null
          description?: string | null
          direction: string
          id?: string
          notes?: string | null
          occurredAt?: string
          ownerShopId: string
          paidTo?: string | null
          referenceId?: string | null
          referenceType?: string | null
          shopId: string
          transferId?: string | null
          type: string
          updatedAt?: string
        }
        Update: {
          accountId?: string
          actorName?: string | null
          actorRole?: string | null
          amount?: number
          category?: string | null
          counterpartyAccountId?: string | null
          createdAt?: string
          createdBy?: string | null
          description?: string | null
          direction?: string
          id?: string
          notes?: string | null
          occurredAt?: string
          ownerShopId?: string
          paidTo?: string | null
          referenceId?: string | null
          referenceType?: string | null
          shopId?: string
          transferId?: string | null
          type?: string
          updatedAt?: string
        }
        Relationships: [
          {
            foreignKeyName: "finance_transactions_accountId_fkey"
            columns: ["accountId"]
            isOneToOne: false
            referencedRelation: "finance_accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_logs: {
        Row: {
          action: string | null
          actorName: string | null
          actorRole: string | null
          change: number | null
          createdAt: string | null
          createdAtClient: string | null
          createdBy: string | null
          id: string
          mlChange: number | null
          newStock: number | null
          newStockMl: number | null
          notes: string | null
          previousStock: number | null
          productId: string | null
          productName: string | null
          quantityChange: number | null
          reason: string | null
          shopId: string
          type: string | null
          userName: string | null
        }
        Insert: {
          action?: string | null
          actorName?: string | null
          actorRole?: string | null
          change?: number | null
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          id: string
          mlChange?: number | null
          newStock?: number | null
          newStockMl?: number | null
          notes?: string | null
          previousStock?: number | null
          productId?: string | null
          productName?: string | null
          quantityChange?: number | null
          reason?: string | null
          shopId: string
          type?: string | null
          userName?: string | null
        }
        Update: {
          action?: string | null
          actorName?: string | null
          actorRole?: string | null
          change?: number | null
          createdAt?: string | null
          createdAtClient?: string | null
          createdBy?: string | null
          id?: string
          mlChange?: number | null
          newStock?: number | null
          newStockMl?: number | null
          notes?: string | null
          previousStock?: number | null
          productId?: string | null
          productName?: string | null
          quantityChange?: number | null
          reason?: string | null
          shopId?: string
          type?: string | null
          userName?: string | null
        }
        Relationships: []
      }
      personal_expenses: {
        Row: {
          amount: number | null
          category: string | null
          createdAt: string | null
          createdAtClient: string | null
          description: string | null
          id: string
          shopId: string
        }
        Insert: {
          amount?: number | null
          category?: string | null
          createdAt?: string | null
          createdAtClient?: string | null
          description?: string | null
          id: string
          shopId: string
        }
        Update: {
          amount?: number | null
          category?: string | null
          createdAt?: string | null
          createdAtClient?: string | null
          description?: string | null
          id?: string
          shopId?: string
        }
        Relationships: []
      }
      products: {
        Row: {
          bottleSize: string | null
          brand: string | null
          category: string | null
          costPrice: number | null
          createdAt: string | null
          createdAtClient: string | null
          id: string
          imageUrl: string | null
          lastPurchaseAt?: string | null
          lastPurchasePrice?: number | null
          lastPurchaseSource?: string | null
          lastPurchaseSourceId?: string | null
          lowStockAlert: number | null
          manualLastPurchaseAt?: string | null
          manualLastPurchasePrice?: number | null
          minStockLevel: number | null
          name: string
          nicotineLevel: number | null
          pricePerMl: number | null
          sellingPrice: number | null
          shopId: string
          stockQuantity: number | null
          unit: string | null
          unitCostPerMl: number | null
          updatedAt: string | null
        }
        Insert: {
          bottleSize?: string | null
          brand?: string | null
          category?: string | null
          costPrice?: number | null
          createdAt?: string | null
          createdAtClient?: string | null
          id: string
          imageUrl?: string | null
          lastPurchaseAt?: string | null
          lastPurchasePrice?: number | null
          lastPurchaseSource?: string | null
          lastPurchaseSourceId?: string | null
          lowStockAlert?: number | null
          manualLastPurchaseAt?: string | null
          manualLastPurchasePrice?: number | null
          minStockLevel?: number | null
          name: string
          nicotineLevel?: number | null
          pricePerMl?: number | null
          sellingPrice?: number | null
          shopId: string
          stockQuantity?: number | null
          unit?: string | null
          unitCostPerMl?: number | null
          updatedAt?: string | null
        }
        Update: {
          bottleSize?: string | null
          brand?: string | null
          category?: string | null
          costPrice?: number | null
          createdAt?: string | null
          createdAtClient?: string | null
          id?: string
          imageUrl?: string | null
          lastPurchaseAt?: string | null
          lastPurchasePrice?: number | null
          lastPurchaseSource?: string | null
          lastPurchaseSourceId?: string | null
          lowStockAlert?: number | null
          manualLastPurchaseAt?: string | null
          manualLastPurchasePrice?: number | null
          minStockLevel?: number | null
          name?: string
          nicotineLevel?: number | null
          pricePerMl?: number | null
          sellingPrice?: number | null
          shopId?: string
          stockQuantity?: number | null
          unit?: string | null
          unitCostPerMl?: number | null
          updatedAt?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          createdAt: string | null
          email: string | null
          id: string
          role: string
          shopId: string | null
          username: string
        }
        Insert: {
          createdAt?: string | null
          email?: string | null
          id: string
          role?: string
          shopId?: string | null
          username: string
        }
        Update: {
          createdAt?: string | null
          email?: string | null
          id?: string
          role?: string
          shopId?: string | null
          username?: string
        }
        Relationships: []
      }
      purchases: {
        Row: {
          created_at: string | null
          id: string
          product_id: string
          purchase_date: string
          purchase_price: number
          quantity: number
          shop_id: string
          supplier_id: string
        }
        Insert: {
          created_at?: string | null
          id?: string
          product_id: string
          purchase_date: string
          purchase_price: number
          quantity: number
          shop_id: string
          supplier_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          product_id?: string
          purchase_date?: string
          purchase_price?: number
          quantity?: number
          shop_id?: string
          supplier_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchases_supplier_id_fkey"
            columns: ["supplier_id"]
            isOneToOne: false
            referencedRelation: "suppliers"
            referencedColumns: ["id"]
          },
        ]
      }
      sales: {
        Row: {
          actorName: string | null
          actorRole: string | null
          createdAt: string | null
          customerId: string | null
          id: string
          items: Json | null
          notes: string | null
          paymentMethod: string | null
          saleDate: string | null
          saleDateClient: string | null
          shopId: string
          splitAmounts: Json | null
          totalAmount: number
          totalCOGS: number | null
          totalProfit: number | null
          updatedAt: string | null
          userName: string | null
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          createdAt?: string | null
          customerId?: string | null
          id: string
          items?: Json | null
          notes?: string | null
          paymentMethod?: string | null
          saleDate?: string | null
          saleDateClient?: string | null
          shopId: string
          splitAmounts?: Json | null
          totalAmount?: number
          totalCOGS?: number | null
          totalProfit?: number | null
          updatedAt?: string | null
          userName?: string | null
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          createdAt?: string | null
          customerId?: string | null
          id?: string
          items?: Json | null
          notes?: string | null
          paymentMethod?: string | null
          saleDate?: string | null
          saleDateClient?: string | null
          shopId?: string
          splitAmounts?: Json | null
          totalAmount?: number
          totalCOGS?: number | null
          totalProfit?: number | null
          updatedAt?: string | null
          userName?: string | null
        }
        Relationships: []
      }
      settings: {
        Row: {
          accentColor: string | null
          currency: string | null
          footerMessage: string | null
          invoiceFooter: string | null
          invoicePrefix: string | null
          lastBackupDate: string | null
          logoUrl: string | null
          lowStockThreshold: number | null
          shopAddress: string | null
          shopEmail: string | null
          shopId: string
          shopLogo: string | null
          shopName: string | null
          shopPhone: string | null
          shopWebsite: string | null
          showCustomerDetails: boolean | null
          showPaymentMethod: boolean | null
          showShopAddress: boolean | null
          showShopEmail: boolean | null
          showShopPhone: boolean | null
          showTaxDetails: boolean | null
          taxRate: number | null
          themeColor: string | null
          updatedAt: string | null
        }
        Insert: {
          accentColor?: string | null
          currency?: string | null
          footerMessage?: string | null
          invoiceFooter?: string | null
          invoicePrefix?: string | null
          lastBackupDate?: string | null
          logoUrl?: string | null
          lowStockThreshold?: number | null
          shopAddress?: string | null
          shopEmail?: string | null
          shopId: string
          shopLogo?: string | null
          shopName?: string | null
          shopPhone?: string | null
          shopWebsite?: string | null
          showCustomerDetails?: boolean | null
          showPaymentMethod?: boolean | null
          showShopAddress?: boolean | null
          showShopEmail?: boolean | null
          showShopPhone?: boolean | null
          showTaxDetails?: boolean | null
          taxRate?: number | null
          themeColor?: string | null
          updatedAt?: string | null
        }
        Update: {
          accentColor?: string | null
          currency?: string | null
          footerMessage?: string | null
          invoiceFooter?: string | null
          invoicePrefix?: string | null
          lastBackupDate?: string | null
          logoUrl?: string | null
          lowStockThreshold?: number | null
          shopAddress?: string | null
          shopEmail?: string | null
          shopId?: string
          shopLogo?: string | null
          shopName?: string | null
          shopPhone?: string | null
          shopWebsite?: string | null
          showCustomerDetails?: boolean | null
          showPaymentMethod?: boolean | null
          showShopAddress?: boolean | null
          showShopEmail?: boolean | null
          showShopPhone?: boolean | null
          showTaxDetails?: boolean | null
          taxRate?: number | null
          themeColor?: string | null
          updatedAt?: string | null
        }
        Relationships: []
      }
      shop_links: {
        Row: {
          createdAt: string
          createdBy: string | null
          shopA: string
          shopB: string
        }
        Insert: {
          createdAt?: string
          createdBy?: string | null
          shopA: string
          shopB: string
        }
        Update: {
          createdAt?: string
          createdBy?: string | null
          shopA?: string
          shopB?: string
        }
        Relationships: []
      }
      stock_alerts: {
        Row: {
          active: boolean | null
          createdAt: string | null
          id: string
          productId: string | null
          shopId: string
          threshold: number | null
        }
        Insert: {
          active?: boolean | null
          createdAt?: string | null
          id: string
          productId?: string | null
          shopId: string
          threshold?: number | null
        }
        Update: {
          active?: boolean | null
          createdAt?: string | null
          id?: string
          productId?: string | null
          shopId?: string
          threshold?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_alerts_productId_fkey"
            columns: ["productId"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      suppliers: {
        Row: {
          city: string | null
          contact_number: string | null
          created_at: string | null
          email: string | null
          id: string
          name: string
          shop_id: string
        }
        Insert: {
          city?: string | null
          contact_number?: string | null
          created_at?: string | null
          email?: string | null
          id?: string
          name: string
          shop_id: string
        }
        Update: {
          city?: string | null
          contact_number?: string | null
          created_at?: string | null
          email?: string | null
          id?: string
          name?: string
          shop_id?: string
        }
        Relationships: []
      }
      stock_transfers: {
        Row: {
          clientMutationId: string
          createdAt: string
          createdBy: string
          createdByName: string | null
          fromShop: string
          fromShopName: string | null
          id: string
          lineCount: number
          note: string | null
          payableAccountId?: string | null
          payableAccountName?: string | null
          payableBalanceAfter?: number | null
          receivableBalanceAfter?: number | null
          postedTotal?: number | null
          receivableAccountId?: string | null
          receivableAccountName?: string | null
          reversalReason?: string | null
          reversedAt?: string | null
          reversedBy?: string | null
          reversedByName?: string | null
          roundingDifference?: number | null
          status: string
          toShop: string
          toShopName: string | null
          totalValue?: number | null
          nettingRepairedAt?: string | null
          nettingRepairedBy?: string | null
          nettingRepairCount?: number
          nettingRepairTotal?: number
          offsetPayableAccountId?: string | null
          offsetPayableAccountName?: string | null
          offsetPayableBalanceAfter?: number | null
          offsetReceivableAccountId?: string | null
          offsetReceivableAccountName?: string | null
          offsetReceivableBalanceAfter?: number | null
          offsetTotal?: number
          remainderTotal?: number | null
        }
        Insert: {
          clientMutationId: string
          createdAt?: string
          createdBy: string
          createdByName?: string | null
          fromShop: string
          fromShopName?: string | null
          id?: string
          lineCount?: number
          note?: string | null
          payableAccountId?: string | null
          payableAccountName?: string | null
          payableBalanceAfter?: number | null
          receivableBalanceAfter?: number | null
          postedTotal?: number | null
          receivableAccountId?: string | null
          receivableAccountName?: string | null
          reversalReason?: string | null
          reversedAt?: string | null
          reversedBy?: string | null
          reversedByName?: string | null
          roundingDifference?: number | null
          status?: string
          toShop: string
          toShopName?: string | null
          totalValue?: number | null
          nettingRepairedAt?: string | null
          nettingRepairedBy?: string | null
          nettingRepairCount?: number
          nettingRepairTotal?: number
          offsetPayableAccountId?: string | null
          offsetPayableAccountName?: string | null
          offsetPayableBalanceAfter?: number | null
          offsetReceivableAccountId?: string | null
          offsetReceivableAccountName?: string | null
          offsetReceivableBalanceAfter?: number | null
          offsetTotal?: number
          remainderTotal?: number | null
        }
        Update: {
          clientMutationId?: string
          createdAt?: string
          createdBy?: string
          createdByName?: string | null
          fromShop?: string
          fromShopName?: string | null
          id?: string
          lineCount?: number
          note?: string | null
          payableAccountId?: string | null
          payableAccountName?: string | null
          payableBalanceAfter?: number | null
          receivableBalanceAfter?: number | null
          postedTotal?: number | null
          receivableAccountId?: string | null
          receivableAccountName?: string | null
          reversalReason?: string | null
          reversedAt?: string | null
          reversedBy?: string | null
          reversedByName?: string | null
          roundingDifference?: number | null
          status?: string
          toShop?: string
          toShopName?: string | null
          totalValue?: number | null
          nettingRepairedAt?: string | null
          nettingRepairedBy?: string | null
          nettingRepairCount?: number
          nettingRepairTotal?: number
          offsetPayableAccountId?: string | null
          offsetPayableAccountName?: string | null
          offsetPayableBalanceAfter?: number | null
          offsetReceivableAccountId?: string | null
          offsetReceivableAccountName?: string | null
          offsetReceivableBalanceAfter?: number | null
          offsetTotal?: number
          remainderTotal?: number | null
        }
        Relationships: []
      }
      stock_transfer_items: {
        Row: {
          bottlesCreated: number
          bottlesMoved: number
          category: string | null
          costPerUnit: number | null
          createdProduct: boolean
          fromProductId: string
          lastPurchasePrice?: number | null
          matchedBy: string | null
          mlPerUnit: number | null
          priceDate?: string | null
          priceSource?: string | null
          priceSourceId?: string | null
          productName: string | null
          quantity: number
          stockMoved: number
          toProductId: string
          toProductName: string | null
          transferId: string
          transferValue?: number | null
        }
        Insert: {
          bottlesCreated?: number
          bottlesMoved?: number
          category?: string | null
          costPerUnit?: number | null
          createdProduct?: boolean
          fromProductId: string
          lastPurchasePrice?: number | null
          matchedBy?: string | null
          mlPerUnit?: number | null
          priceDate?: string | null
          priceSource?: string | null
          priceSourceId?: string | null
          productName?: string | null
          quantity: number
          stockMoved: number
          toProductId: string
          toProductName?: string | null
          transferId: string
          transferValue?: number | null
        }
        Update: {
          bottlesCreated?: number
          bottlesMoved?: number
          category?: string | null
          costPerUnit?: number | null
          createdProduct?: boolean
          fromProductId?: string
          lastPurchasePrice?: number | null
          matchedBy?: string | null
          mlPerUnit?: number | null
          priceDate?: string | null
          priceSource?: string | null
          priceSourceId?: string | null
          productName?: string | null
          quantity?: number
          stockMoved?: number
          toProductId?: string
          toProductName?: string | null
          transferId?: string
          transferValue?: number | null
        }
        Relationships: []
      }
      utility_bills: {
        Row: {
          actorName: string | null
          actorRole: string | null
          amount: number
          baselineBefore: Json | null
          billDate: string
          createdAt: string
          createdBy: string | null
          currentReading: number
          dueDate: string | null
          estimatedAmount: number | null
          estimatedUnits: number | null
          id: string
          meterId: string
          nextBillDate: string | null
          nextDueDate: string | null
          notes: string | null
          periodEnd: string
          periodStart: string
          previousReading: number
          shopId: string
          unitsBilled: number
          updatedAt: string
          vendorBillId: string | null
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          amount: number
          baselineBefore?: Json | null
          billDate: string
          createdAt?: string
          createdBy?: string | null
          currentReading: number
          dueDate?: string | null
          estimatedAmount?: number | null
          estimatedUnits?: number | null
          id: string
          meterId: string
          nextBillDate?: string | null
          nextDueDate?: string | null
          notes?: string | null
          periodEnd: string
          periodStart: string
          previousReading: number
          shopId: string
          unitsBilled: number
          updatedAt?: string
          vendorBillId?: string | null
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          amount: number
          baselineBefore?: Json | null
          billDate: string
          createdAt?: string
          createdBy?: string | null
          currentReading: number
          dueDate?: string | null
          estimatedAmount?: number | null
          estimatedUnits?: number | null
          id: string
          meterId: string
          nextBillDate?: string | null
          nextDueDate?: string | null
          notes?: string | null
          periodEnd: string
          periodStart: string
          previousReading: number
          shopId: string
          unitsBilled: number
          updatedAt?: string
          vendorBillId?: string | null
        }
        Relationships: []
      }
      cash_reconciliations: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      customer_cash_exchanges: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      fund_additions: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      credit_waivers: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      fund_addition_reclassifications: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      balance_sheet_partners: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      balance_sheet_opening_entries: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      chart_of_accounts: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      coa_mappings: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      liability_payments: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      liability_charges: {
        Row: { [key: string]: Json }
        Insert: { [key: string]: Json }
        Update: { [key: string]: Json }
        Relationships: []
      }
      utility_meters: {
        Row: {
          actorName: string | null
          actorRole: string | null
          alertDailyUnits: number | null
          billingCycleStartDate: string | null
          createdAt: string
          createdBy: string | null
          effectiveRate: number
          fixedCharges: number
          flatRate: number
          fuelAdjustmentPerUnit: number
          id: string
          isActive: boolean
          lastBillDate: string | null
          lastBilledReading: number
          meterNumber: string | null
          minimumBill: number
          name: string
          nextBillDate: string | null
          nextDueDate: string | null
          notes: string | null
          otherCharges: number
          providerName: string | null
          shopId: string
          slabs: Json
          tariffMode: string
          taxPercent: number
          updatedAt: string
          utilityType: string
          vendorId: string | null
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          alertDailyUnits?: number | null
          billingCycleStartDate?: string | null
          createdAt?: string
          createdBy?: string | null
          effectiveRate?: number
          fixedCharges?: number
          flatRate?: number
          fuelAdjustmentPerUnit?: number
          id: string
          isActive?: boolean
          lastBillDate?: string | null
          lastBilledReading?: number
          meterNumber?: string | null
          minimumBill?: number
          name: string
          nextBillDate?: string | null
          nextDueDate?: string | null
          notes?: string | null
          otherCharges?: number
          providerName?: string | null
          shopId: string
          slabs?: Json
          tariffMode?: string
          taxPercent?: number
          updatedAt?: string
          utilityType?: string
          vendorId?: string | null
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          alertDailyUnits?: number | null
          billingCycleStartDate?: string | null
          createdAt?: string
          createdBy?: string | null
          effectiveRate?: number
          fixedCharges?: number
          flatRate?: number
          fuelAdjustmentPerUnit?: number
          id: string
          isActive?: boolean
          lastBillDate?: string | null
          lastBilledReading?: number
          meterNumber?: string | null
          minimumBill?: number
          name: string
          nextBillDate?: string | null
          nextDueDate?: string | null
          notes?: string | null
          otherCharges?: number
          providerName?: string | null
          shopId: string
          slabs?: Json
          tariffMode?: string
          taxPercent?: number
          updatedAt?: string
          utilityType?: string
          vendorId?: string | null
        }
        Relationships: []
      }
      utility_readings: {
        Row: {
          actorName: string | null
          actorRole: string | null
          createdAt: string
          createdBy: string | null
          id: string
          meterId: string
          note: string | null
          readingDate: string
          readingValue: number
          shopId: string
          updatedAt: string
        }
        Insert: {
          actorName?: string | null
          actorRole?: string | null
          createdAt?: string
          createdBy?: string | null
          id: string
          meterId: string
          note?: string | null
          readingDate: string
          readingValue: number
          shopId: string
          updatedAt?: string
        }
        Update: {
          actorName?: string | null
          actorRole?: string | null
          createdAt?: string
          createdBy?: string | null
          id: string
          meterId: string
          note?: string | null
          readingDate: string
          readingValue: number
          shopId: string
          updatedAt?: string
        }
        Relationships: []
      }
      users: {
        Row: {
          created_at: string | null
          email: string
          id: string
          role: string
          shop_id: string | null
          updated_at: string | null
          username: string
        }
        Insert: {
          created_at?: string | null
          email: string
          id?: string
          role: string
          shop_id?: string | null
          updated_at?: string | null
          username: string
        }
        Update: {
          created_at?: string | null
          email?: string
          id?: string
          role?: string
          shop_id?: string | null
          updated_at?: string | null
          username?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      archive_finance_account: {
        Args: {
          p_id: string
        }
        Returns: Json
      }
      create_finance_account: {
        Args: {
          p_account_number?: string | null
          p_bank_name?: string | null
          p_id: string
          p_name: string
          p_opening_balance?: number
          p_opening_tx_id?: string | null
          p_shop_id: string
          p_type: string
        }
        Returns: Json
      }
      delete_bill: {
        Args: {
          p_bill_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      delete_expense: {
        Args: {
          p_expense_id: string
          p_rev_tx_id?: string | null
          p_shop_id: string
        }
        Returns: Json
      }
      delete_recurring_bill: {
        Args: {
          p_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      delete_vendor: {
        Args: {
          p_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      reverse_bill_payment: {
        Args: {
          p_payment_id: string
          p_rev_tx_id?: string | null
          p_shop_id: string
        }
        Returns: Json
      }
      set_recurring_bill_active: {
        Args: {
          p_id: string
          p_is_active: boolean
          p_shop_id: string
        }
        Returns: Json
      }
      ensure_shop_finance_accounts: {
        Args: {
          p_shop_id?: string | null
        }
        Returns: Json
      }
      get_linked_shops_finance_summary: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      create_finance_account_v2: {
        Args: {
          p_id: string
          p_shop_id: string
          p_name: string
          p_type: string
          p_bank_name?: string | null
          p_account_number?: string | null
          p_opening_balance?: number
          p_opening_tx_id?: string | null
          p_account_class?: string | null
          p_share_scope?: string | null
        }
        Returns: Json
      }
      update_finance_account_v2: {
        Args: {
          p_id: string
          p_name: string
          p_bank_name?: string | null
          p_account_number?: string | null
          p_account_class?: string | null
          p_share_scope?: string | null
        }
        Returns: Json
      }
      create_finance_account_v3: {
        Args: {
          p_id: string
          p_shop_id: string
          p_name: string
          p_type: string
          p_bank_name?: string | null
          p_account_number?: string | null
          p_opening_balance?: number
          p_opening_tx_id?: string | null
          p_account_class?: string | null
          p_share_scope?: string | null
          p_access_scope?: string | null
        }
        Returns: Json
      }
      update_finance_account_v3: {
        Args: {
          p_id: string
          p_name: string
          p_bank_name?: string | null
          p_account_number?: string | null
          p_account_class?: string | null
          p_share_scope?: string | null
          p_access_scope?: string | null
        }
        Returns: Json
      }
      process_checkout: {
        Args: {
          p_bottle_updates: Json
          p_credit_increment: number
          p_customer_id: string
          p_inventory_logs: Json
          p_product_updates: Json
          p_sale_data: Json
          p_shop_id: string
        }
        Returns: Json
      }
      process_reversal: {
        Args: {
          p_bottle_updates: Json
          p_credit_decrement: number
          p_customer_id: string
          p_delete_sale: boolean
          p_inventory_logs: Json
          p_product_updates: Json
          p_sale_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      edit_sale_receipt: {
        Args: {
          p_bottle_updates: Json
          p_edit_id: string
          p_expected_updated_at: string | null
          p_inventory_logs: Json
          p_product_updates: Json
          p_sale_data: Json
          p_sale_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      process_stock_adjustment: {
        Args: {
          p_bottle_inserts: Json
          p_bottle_updates: Json
          p_inventory_logs: Json
          p_product_id: string
          p_product_update: Json
          p_shop_id: string
        }
        Returns: undefined
      }
      record_credit_payment: {
        Args: {
          p_amount: number
          p_credit_id: string
          p_customer_id: string
          p_description?: string | null
          p_payment_method?: string
          p_shop_id: string
          p_tx_id: string
        }
        Returns: Json
      }
      record_expense: {
        Args: {
          p_account_id: string
          p_amount: number
          p_category: string
          p_description: string
          p_expense_date: string
          p_expense_id: string
          p_shop_id: string
          p_tx_id: string
          p_vendor_id?: string | null
        }
        Returns: Json
      }
      record_paid_inventory_expense: {
        Args: {
          p_account_id: string
          p_category: string
          p_description: string
          p_expense_date: string
          p_expense_id: string
          p_items: Json
          p_shop_id: string
          p_tx_id: string
          p_vendor_id: string
        }
        Returns: Json
      }
      record_opening_balance: {
        Args: {
          p_account_id: string
          p_amount: number
          p_id: string
          p_notes?: string | null
          p_occurred_at?: string | null
          p_shop_id: string
        }
        Returns: Json
      }
      record_payout: {
        Args: {
          p_account_id: string
          p_amount: number
          p_category: string
          p_description?: string | null
          p_id: string
          p_notes?: string | null
          p_occurred_at?: string | null
          p_paid_to: string
          p_shop_id: string
        }
        Returns: Json
      }
      reverse_finance_transaction: {
        Args: {
          p_id: string
          p_occurred_at?: string | null
          p_original_tx_id: string
          p_reason: string
          p_shop_id: string
        }
        Returns: Json
      }
      transfer_funds: {
        Args: {
          p_amount: number
          p_description?: string | null
          p_from_account_id: string
          p_in_tx_id: string
          p_notes?: string | null
          p_occurred_at?: string | null
          p_out_tx_id: string
          p_shop_id: string
          p_to_account_id: string
          p_transfer_id: string
        }
        Returns: Json
      }
      update_expense: {
        Args: {
          p_account_id?: string | null
          p_amount: number
          p_category: string
          p_description: string
          p_expense_date: string
          p_expense_id: string
          p_new_tx_id?: string | null
          p_rev_tx_id?: string | null
          p_shop_id: string
        }
        Returns: Json
      }
      delete_allowance_usage: {
        Args: { p_shop_id: string; p_usage_id: string }
        Returns: Json
      }
      delete_employee_allowance: {
        Args: { p_allowance_id: string; p_shop_id: string }
        Returns: Json
      }
      upsert_allowance_usage: {
        Args: {
          p_allowance_id: string
          p_amount_payable?: number
          p_id: string
          p_kind: string
          p_note?: string | null
          p_product_name?: string | null
          p_quantity: number
          p_shop_id: string
          p_usage_date: string
        }
        Returns: Json
      }
      upsert_employee_allowance: {
        Args: {
          p_coil_benefit_type?: string
          p_coil_monthly_limit?: number
          p_coil_price?: number
          p_customer_id: string
          p_employee_key?: string | null
          p_employee_name: string
          p_id: string
          p_is_active?: boolean
          p_monthly_ml_allowance?: number
          p_notes?: string | null
          p_overuse_charge_mode?: string | null
          p_custom_over_ml_rate?: number | null
          p_custom_over_coil_amount?: number | null
          p_overuse_mode?: string
          p_shop_id: string
        }
        Returns: Json
      }
      get_employee_allowance_combined: {
        Args: { p_employee_key: string; p_month: string; p_shop_id: string }
        Returns: Json
      }
      record_allowance_usage_by_code: {
        Args: {
          p_code: string
          p_kind: string
          p_note?: string | null
          p_product_name?: string | null
          p_quantity: number
          p_shop_id: string
        }
        Returns: Json
      }
      set_employee_code: {
        Args: { p_allowance_id: string; p_code: string; p_shop_id: string }
        Returns: Json
      }
      verify_employee_code: {
        Args: { p_code: string; p_shop_id: string }
        Returns: Json
      }
      preview_transfer_v2: {
        Args: { p_items: Json; p_to_shop: string }
        Returns: Json
      }
      reverse_stock_transfer: {
        Args: { p_reason?: string | null; p_transfer_id: string }
        Returns: Json
      }
      set_product_last_purchase_price: {
        Args: { p_at?: string | null; p_price?: number | null; p_product_id: string }
        Returns: Json
      }
      delete_utility_actual_bill: {
        Args: {
          p_bill_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      delete_utility_meter: {
        Args: {
          p_meter_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      delete_utility_reading: {
        Args: {
          p_reading_id: string
          p_shop_id: string
        }
        Returns: Json
      }
      record_utility_actual_bill: {
        Args: {
          p_amount?: number
          p_bill_date: string
          p_create_vendor_bill?: boolean
          p_current_reading?: number
          p_due_date?: string | null
          p_estimated_amount?: number | null
          p_estimated_units?: number | null
          p_id: string
          p_meter_id: string
          p_next_bill_date?: string | null
          p_next_due_date?: string | null
          p_notes?: string | null
          p_period_end: string
          p_period_start: string
          p_previous_reading?: number
          p_shop_id: string
          p_units_billed?: number | null
        }
        Returns: Json
      }
      get_account_reconciliation_accounts: {
        Args: { p_shop_id: string }
        Returns: Json
      }
      get_cash_reconciliation_preview: {
        Args: { p_account_id?: string | null; p_business_date: string; p_shop_id: string }
        Returns: Json
      }
      submit_cash_reconciliation: {
        Args: {
          p_account_id: string; p_business_date: string;
          p_counted_closing: number; p_denominations?: Json;
          p_id: string; p_note?: string | null; p_reason?: string | null;
          p_shop_id: string
        }
        Returns: Json
      }
      approve_cash_reconciliation: {
        Args: { p_id: string; p_shop_id: string }
        Returns: Json
      }
      reverse_cash_reconciliation: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      delete_cash_reconciliation: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      reclassify_fund_addition: {
        Args: {
          p_counterparty_name?: string | null; p_fund_addition_id: string;
          p_id: string; p_new_source_type: string; p_reason: string;
          p_receivable_type?: string | null; p_shop_id: string
        }
        Returns: Json
      }
      reverse_fund_reclassification: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      create_fund_addition: {
        Args: {
          p_account_id: string; p_amount: number; p_id: string;
          p_note?: string | null; p_occurred_at?: string;
          p_reference?: string | null; p_shop_id: string;
          p_source_name?: string | null; p_source_type: string
        }
        Returns: Json
      }
      update_fund_addition: {
        Args: {
          p_account_id: string; p_amount: number; p_id: string;
          p_note?: string | null; p_occurred_at?: string;
          p_reference?: string | null; p_shop_id: string;
          p_source_name?: string | null; p_source_type: string
        }
        Returns: Json
      }
      reverse_fund_addition: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      delete_fund_addition: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      create_customer_cash_exchange: {
        Args: {
          p_cash_account_id: string; p_cash_amount: number;
          p_customer_name?: string | null; p_customer_phone?: string | null;
          p_direction: string; p_id: string; p_note?: string | null;
          p_online_account_id: string; p_online_amount: number;
          p_reference?: string | null; p_shop_id: string
        }
        Returns: Json
      }
      update_customer_cash_exchange: {
        Args: {
          p_cash_account_id: string; p_cash_amount: number;
          p_customer_name?: string | null; p_customer_phone?: string | null;
          p_direction: string; p_id: string; p_note?: string | null;
          p_online_account_id: string; p_online_amount: number;
          p_reference?: string | null; p_shop_id: string
        }
        Returns: Json
      }
      reverse_customer_cash_exchange: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      delete_customer_cash_exchange: {
        Args: { p_id: string; p_reason?: string | null; p_shop_id: string }
        Returns: Json
      }
      record_utility_reading: {
        Args: {
          p_id: string
          p_meter_id: string
          p_note?: string | null
          p_reading_date: string
          p_reading_value: number
          p_shop_id: string
        }
        Returns: Json
      }
      update_utility_actual_bill: {
        Args: {
          p_amount?: number
          p_bill_date: string
          p_create_vendor_bill?: boolean
          p_current_reading?: number
          p_due_date?: string | null
          p_estimated_amount?: number | null
          p_estimated_units?: number | null
          p_id: string
          p_meter_id: string
          p_next_bill_date?: string | null
          p_next_due_date?: string | null
          p_notes?: string | null
          p_period_end: string
          p_period_start: string
          p_previous_reading?: number
          p_shop_id: string
          p_units_billed?: number | null
        }
        Returns: Json
      }
      upsert_utility_meter: {
        Args: {
          p_alert_daily_units?: number | null
          p_billing_cycle_start_date?: string | null
          p_effective_rate?: number
          p_fixed_charges?: number
          p_flat_rate?: number
          p_fuel_adjustment_per_unit?: number
          p_id: string
          p_is_active?: boolean
          p_last_bill_date?: string | null
          p_last_billed_reading?: number
          p_meter_number?: string | null
          p_minimum_bill?: number
          p_name: string
          p_next_bill_date?: string | null
          p_next_due_date?: string | null
          p_notes?: string | null
          p_other_charges?: number
          p_provider_name?: string | null
          p_shop_id: string
          p_slabs?: Json
          p_tariff_mode?: string
          p_tax_percent?: number
          p_utility_type: string
          p_vendor_id?: string | null
        }
        Returns: Json
      }
      update_finance_account: {
        Args: {
          p_account_number?: string | null
          p_bank_name?: string | null
          p_id: string
          p_name: string
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
